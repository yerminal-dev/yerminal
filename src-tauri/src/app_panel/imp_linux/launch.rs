use super::*;
use std::time::{Duration, Instant};

/// How long a launch has to show its window.
pub const LAUNCH_WAIT: Duration = Duration::from_secs(15);
const POLL_INTERVAL: Duration = Duration::from_millis(100);

/// A window in the shape the shared selection (`pick_new_window`, `pick_custom_window`) reads. The
/// style bits stand for what they mean there: an ordinary window is a framed one without an
/// owner, anything else a tool window. `exe` is empty when the process cannot be read.
pub fn as_top_window(window: &WindowInfo) -> TopWindow {
    TopWindow {
        hwnd: window.id,
        pid: window.pid,
        class: window.class.clone(),
        title: window.title.clone(),
        visible: window.visible && !window.minimized,
        has_owner: !window.normal,
        exe: exe_of(window.pid),
        style: if window.normal { WS_CAPTION } else { 0 },
        ex_style: if window.normal { 0 } else { WS_EX_TOOLWINDOW },
    }
}

fn exe_of(pid: u32) -> String {
    if pid == 0 {
        return String::new();
    }
    std::fs::read_link(format!("/proc/{pid}/exe"))
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// Asks `pick` for the window a launch caused until it finds one; None at `deadline`. The caller
/// lists the windows once before the launch, for the `before` of the shared selection. A list the
/// desktop did not give counts as "not there yet".
pub fn wait_for_window(
    host: &dyn LinuxHost,
    deadline: Instant,
    mut pick: impl FnMut(&[TopWindow]) -> Option<WindowId>,
) -> Option<WindowId> {
    poll_windows(host, deadline, |windows| {
        let windows: Vec<TopWindow> = windows.iter().map(as_top_window).collect();
        pick(&windows)
    })
}

/// `wait_for_window` on what the host reports itself (sandbox id included).
fn poll_windows<T>(
    host: &dyn LinuxHost,
    deadline: Instant,
    mut pick: impl FnMut(&[WindowInfo]) -> Option<T>,
) -> Option<T> {
    loop {
        if let Some(found) = pick(&host.list().unwrap_or_default()) {
            return Some(found);
        }
        if Instant::now() >= deadline {
            return None;
        }
        std::thread::sleep(POLL_INTERVAL);
    }
}

/// Shown when a launch cannot be told from another window that opened at the same moment.
pub const AMBIGUOUS_WINDOW_MESSAGE: &str =
    "More than one new window could be this app. Close the extra ones and try again.";

/// Runs `launch` and returns the one new window that `ours` recognises. Windows that were open
/// before are never looked at. A window is taken only when two looks in a row show it alone; two
/// at once are an error, never a guess. `none` is the message when no window came.
pub fn launch_and_find(
    host: &dyn LinuxHost,
    wait: Duration,
    none: &str,
    launch: impl FnOnce() -> Result<u32, String>,
    ours: impl Fn(u32, &TopWindow, &WindowInfo) -> bool,
) -> Result<WindowId, String> {
    // Without this list the user's own windows could not be told from the new one: start nothing.
    let before = host.list().map_err(|e| e.to_string())?;
    let before: Vec<WindowId> = before.iter().map(|w| w.id).collect();
    let pid = launch()?;
    let mut last = None;
    let found = poll_windows(host, Instant::now() + wait, |windows| {
        let fresh = windows.iter().filter(|w| !before.contains(&w.id));
        let mut found = fresh.filter(|w| {
            let top = as_top_window(w);
            is_own_candidate(&top) && ours(pid, &top, w)
        });
        let first = found.next().map(|w| w.id);
        if found.next().is_some() {
            return Some(Err(AMBIGUOUS_WINDOW_MESSAGE.to_owned()));
        }
        let settled = first.is_some() && first == last;
        last = first;
        first.filter(|_| settled).map(Ok)
    });
    found.unwrap_or_else(|| Err(none.to_owned()))
}

/// Starts an argument list, never through a shell: no inherited streams, and a process group of
/// its own, so a signal to yerminal's terminal does not reach it. Returns the process id; the
/// process is never killed from here, only waited for so it leaves no zombie.
pub fn start(argv: &[String], dir: Option<&Path>) -> Result<u32, String> {
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};
    let (program, args) = argv.split_first().ok_or("There is no program to start")?;
    let mut command = Command::new(program);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0);
    if let Some(dir) = dir {
        command.current_dir(dir);
    }
    launch_env::clean(&mut command);
    let mut child = command
        .spawn()
        .map_err(|e| format!("Cannot start {program}: {e}"))?;
    let pid = child.id();
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(pid)
}

/// The parent of a process, from `/proc/<pid>/stat`.
pub fn parent_of(pid: u32) -> Option<u32> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    // The program name in parentheses may hold spaces and parentheses itself.
    let (_, after) = stat.rsplit_once(')')?;
    after.split_whitespace().nth(1)?.parse().ok()
}
