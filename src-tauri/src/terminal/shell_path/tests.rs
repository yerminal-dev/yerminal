//! The PATH asked of the user's shell, against real shells with a `$HOME` of its own.

use std::ffi::{OsStr, OsString};
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::{merge, probe, terminal_shell, PathCache};

const LIMIT: Duration = Duration::from_secs(5);
/// A PATH without any folder a user installs programs in.
const BARE: &str = "/usr/bin:/bin";

fn home(files: &[(&str, &str)]) -> tempfile::TempDir {
    let home = tempfile::tempdir().unwrap();
    for (name, text) in files {
        fs::write(home.path().join(name), text).unwrap();
    }
    home
}

fn script(path: &Path, text: &str) {
    fs::write(path, text).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

fn ask(shell: &str, home: &Path, limit: Duration) -> Option<String> {
    let envs = [
        ("HOME", home.as_os_str()),
        ("PATH", OsStr::new(BARE)),
        ("ZDOTDIR", home.as_os_str()),
    ];
    probe(Path::new(shell), &envs, limit).map(|path| path.into_string().unwrap())
}

fn has(path: &str, entry: &str) -> bool {
    path.split(':').any(|part| part == entry)
}

#[test]
fn text_printed_by_the_start_files_is_ignored() {
    let home = home(&[(".bashrc", "echo Welcome\nprintf 'no newline'\nexport PATH=\"/opt/tools:$PATH\"\ntrap 'echo bye' EXIT\n")]);
    let path = ask("/bin/bash", home.path(), LIMIT).unwrap();
    assert!(has(&path, "/opt/tools"), "{path}");
    assert!(
        !path.contains("Welcome") && !path.contains("bye") && !path.contains('\n'),
        "{path}"
    );
}

#[test]
fn a_bashrc_alone_is_read() {
    let home = home(&[(
        ".bashrc",
        "case $- in *i*) ;; *) return;; esac\nexport PATH=\"$HOME/node/bin:$PATH\"\n",
    )]);
    let path = ask("/bin/bash", home.path(), LIMIT).unwrap();
    assert!(
        has(&path, &format!("{}/node/bin", home.path().display())),
        "{path}"
    );
}

#[test]
fn a_folder_with_npx_is_found_through_the_shell() {
    let home = home(&[(".bashrc", "export PATH=\"$HOME/node/bin:$PATH\"\n")]);
    let bin = home.path().join("node/bin");
    fs::create_dir_all(&bin).unwrap();
    script(&bin.join("npx"), "#!/bin/sh\n");
    let path = ask("/bin/bash", home.path(), LIMIT).unwrap();
    let merged = merge(OsStr::new(&path), Some(OsStr::new(BARE))).unwrap();
    let found = crate::terminal::resolve_sub_agent_program("npx", Some(&merged)).unwrap();
    assert_eq!(PathBuf::from(found), bin.join("npx"));
}

fn alive(pid: &str) -> bool {
    fs::read_to_string(format!("/proc/{pid}/stat")).is_ok_and(|stat| !stat.contains(") Z "))
}

#[test]
#[cfg(target_os = "linux")]
fn a_hanging_start_file_is_given_up_and_its_whole_tree_killed() {
    let home = home(&[(".bashrc", "setsid sh -c 'echo $$ > \"$HOME/away\"; exec sleep 60' &\nsleep 60 &\necho $! > \"$HOME/near\"\nwait\n")]);
    let started = Instant::now();
    assert_eq!(ask("/bin/bash", home.path(), Duration::from_secs(1)), None);
    assert!(
        started.elapsed() < Duration::from_millis(1_500),
        "{:?}",
        started.elapsed()
    );
    for name in ["near", "away"] {
        let pid = fs::read_to_string(home.path().join(name)).unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while alive(pid.trim()) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(!alive(pid.trim()), "{name} still runs");
    }
}

#[test]
fn a_start_file_that_exits_gives_nothing_and_a_failing_command_is_no_failure() {
    let gone = home(&[(".bashrc", "exit 3\n")]);
    assert_eq!(ask("/bin/bash", gone.path(), LIMIT), None);
    let failing = home(&[(".bashrc", "export PATH=\"/opt/tools:$PATH\"\nfalse\n")]);
    assert!(has(
        &ask("/bin/bash", failing.path(), LIMIT).unwrap(),
        "/opt/tools"
    ));
    assert_eq!(ask("/no/such/shell", failing.path(), LIMIT), None);
}

#[test]
fn an_empty_path_gives_nothing() {
    let home = home(&[(".bashrc", "PATH=\nexport PATH\n")]);
    assert_eq!(ask("/bin/bash", home.path(), LIMIT), None);
}

#[test]
fn a_background_program_of_a_start_file_does_not_hold_the_answer() {
    let home = home(&[(".bashrc", "sleep 3 &\nexport PATH=\"/opt/tools:$PATH\"\n")]);
    let started = Instant::now();
    assert!(ask("/bin/bash", home.path(), LIMIT).is_some());
    assert!(
        started.elapsed() < Duration::from_secs(2),
        "{:?}",
        started.elapsed()
    );
}

/// Yerminal's terminals start their shell interactive, not as a login shell; it is asked the same way.
#[test]
fn the_shell_is_asked_the_way_a_terminal_starts_it() {
    let home = home(&[]);
    let shell = home.path().join("zsh");
    script(
        &shell,
        "#!/bin/sh\n[ \"$1 $2 $TERM\" = '-i -c xterm-256color' ] || exit 2\nPATH=/opt/z/bin:/usr/bin\nexport PATH\neval \"$3\"\n",
    );
    assert_eq!(
        ask(shell.to_str().unwrap(), home.path(), LIMIT).unwrap(),
        "/opt/z/bin:/usr/bin"
    );
    let terminal = crate::terminal::launch::resolve_shell(match crate::terminal::default_shell() {
        "zsh" => crate::terminal::ShellKind::Zsh,
        _ => crate::terminal::ShellKind::Bash,
    });
    assert_eq!(terminal_shell(), terminal.ok().map(PathBuf::from));
}

#[test]
fn a_bash_profile_that_skips_bashrc_changes_nothing() {
    let home = home(&[
        (".bash_profile", "export PATH=\"/opt/login-only:$PATH\"\n"),
        (".bashrc", "export PATH=\"/opt/terminal:$PATH\"\n"),
    ]);
    let path = ask("/bin/bash", home.path(), LIMIT).unwrap();
    assert!(has(&path, "/opt/terminal"), "{path}");
    assert!(
        !has(&path, "/opt/login-only"),
        "a terminal does not read it either: {path}"
    );
}

#[test]
fn the_shell_comes_first_without_duplicates_or_relative_entries() {
    let merged = |shell: &str, own: Option<&str>| {
        merge(OsStr::new(shell), own.map(OsStr::new)).map(|path| path.into_string().unwrap())
    };
    assert_eq!(
        merged("/a:/b::.:rel:/a", Some("/c:/b:bin:/c")).as_deref(),
        Some("/a:/b:/c")
    );
    assert_eq!(merged("/a", Some("")).as_deref(), Some("/a"));
    assert_eq!(merged("/a", None).as_deref(), Some("/a"));
    assert_eq!(merged("", Some("/c")), None);
    assert_eq!(merged("rel:.", Some("/c")), None);
}

#[test]
fn the_shell_is_asked_once_and_only_the_first_waits() {
    let cache = Arc::new(PathCache::default());
    let asked = Arc::new(AtomicUsize::new(0));
    for _ in 0..3 {
        let asked = Arc::clone(&asked);
        cache.start(LIMIT, move || {
            asked.fetch_add(1, Ordering::SeqCst);
            std::thread::sleep(Duration::from_millis(200));
            Some(OsString::from("/a"))
        });
    }
    assert_eq!(cache.get(), Some(OsString::from("/a")));
    let started = Instant::now();
    assert_eq!(cache.get(), Some(OsString::from("/a")));
    assert!(started.elapsed() < Duration::from_millis(100));
    assert_eq!(asked.load(Ordering::SeqCst), 1);
}

#[test]
fn a_probe_that_never_answers_delays_no_longer_than_the_limit() {
    let cache = Arc::new(PathCache::default());
    cache.start(Duration::from_millis(200), || {
        std::thread::sleep(Duration::from_secs(3));
        Some(OsString::from("/late"))
    });
    let started = Instant::now();
    assert_eq!(cache.get(), None);
    assert!(started.elapsed() < Duration::from_secs(1));
    let started = Instant::now();
    assert_eq!(cache.get(), None);
    assert!(
        started.elapsed() < Duration::from_millis(100),
        "only the first waits"
    );
}

/// The whole way of a sub-agent's start: the app's PATH lacks the folder, the shell's start file
/// adds it, and the started process has it.
#[test]
#[cfg(target_os = "linux")]
fn a_started_sub_agent_process_has_the_folder_of_the_shell() {
    use portable_pty::{native_pty_system, PtySize};

    let home = home(&[(".bashrc", "export PATH=\"$HOME/node/bin:$PATH\"\n")]);
    let bin = home.path().join("node/bin");
    fs::create_dir_all(&bin).unwrap();
    script(&bin.join("npx"), "#!/bin/sh\n");
    script(&bin.join("fake-agent"), "#!/bin/sh\ncommand -v npx > \"$HOME/npx.tmp\"\nmv \"$HOME/npx.tmp\" \"$HOME/npx\"\nexec sleep 30\n");
    assert_eq!(
        crate::terminal::resolve_sub_agent_program("fake-agent", Some(OsStr::new(BARE))).ok(),
        None
    );
    let asked = ask("/bin/bash", home.path(), LIMIT).unwrap();
    let path = merge(OsStr::new(&asked), Some(OsStr::new(BARE)))
        .unwrap()
        .into_string()
        .unwrap();
    let program =
        crate::terminal::resolve_sub_agent_program("fake-agent", Some(OsStr::new(&path))).unwrap();
    let env = vec![
        ("PATH".to_owned(), path),
        ("HOME".to_owned(), home.path().display().to_string()),
    ];
    let options = crate::terminal::SpawnOptions {
        env,
        args: Vec::new(),
    };
    let command =
        crate::terminal::session::session_command("agent-test", &program, options, home.path());
    let pair = native_pty_system()
        .openpty(PtySize {
            rows: 24,
            cols: 80,
            pixel_width: 0,
            pixel_height: 0,
        })
        .unwrap();
    let mut child = pair.slave.spawn_command(command).unwrap();
    let deadline = Instant::now() + LIMIT;
    while !home.path().join("npx").exists() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(20));
    }
    let environ = fs::read(format!("/proc/{}/environ", child.process_id().unwrap())).unwrap();
    child.kill().unwrap();
    child.wait().unwrap();
    let environ = String::from_utf8_lossy(&environ);
    let own = environ
        .split('\0')
        .find_map(|entry| entry.strip_prefix("PATH="))
        .unwrap();
    assert_eq!(own.split(':').next(), Some(bin.to_str().unwrap()), "{own}");
    assert_eq!(
        fs::read_to_string(home.path().join("npx")).unwrap().trim(),
        bin.join("npx").to_str().unwrap()
    );
}
