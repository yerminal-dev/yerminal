//! Design mode support on Linux: availability decision, starting a target program and finding its
//! window, and capturing the active hosted window (including while hidden).

use super::launch::{parent_of, wait_for_window};
use super::*;
use crate::design::launch::{
    process_start, stop_tree, LaunchError, LaunchSpec, Started, LAUNCH_TIMEOUT,
};
use std::time::{Duration, Instant};

/// Whether design mode is available for this session kind and GNOME extension readiness.
pub(crate) fn available_for(kind: &SessionKind, gnome_ready: bool) -> Result<(), String> {
    match kind {
        SessionKind::X11 => Ok(()),
        SessionKind::GnomeWayland if gnome_ready => Ok(()),
        other => Err(unsupported_message(other)),
    }
}

/// Live availability of design mode on Linux: true on X11 and on GNOME Wayland while the
/// extension is ready (or tabs are open); otherwise false with the reason.
pub fn availability() -> DesignAvailability {
    let kind = detect(&SessionEnv::read());
    let ready = session().is_some();
    match available_for(&kind, ready) {
        Ok(()) => DesignAvailability {
            available: true,
            reason: None,
        },
        Err(reason) => DesignAvailability {
            available: false,
            reason: Some(reason),
        },
    }
}

/// Process group id of `pid`, from `/proc/<pid>/stat` (field 5, right after ppid).
pub(crate) fn pgrp_of(pid: u32) -> Option<u32> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let (_, after) = stat.rsplit_once(')')?;
    after.split_whitespace().nth(2)?.parse().ok()
}

/// Spawns `argv` in its own process group and captures `start_time` BEFORE the reaper thread can
/// reap a fast-exiting wrapper, so `start_time` is preserved even if the wrapper exits at once.
fn spawn_with_start(argv: &[String], dir: &Path) -> Result<(u32, Option<u64>), String> {
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};
    let (program, args) = argv.split_first().ok_or("There is no program to start")?;
    let mut command = Command::new(program);
    command
        .args(args)
        .current_dir(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0);
    launch_env::clean(&mut command);
    let mut child = command
        .spawn()
        .map_err(|e| format!("Cannot start {program}: {e}"))?;
    let pid = child.id();
    let born = process_start(pid);
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok((pid, born))
}

/// Starts a program for the design area (`design_open {target: {command}}`) and waits for a
/// visible top-level window of that process or its tree. Stops only the started tree on timeout.
pub fn start_for_design(spec: &LaunchSpec) -> Result<Started, LaunchError> {
    let Some(session) = session() else {
        return Err(LaunchError::Unsupported(unsupported()));
    };
    start_for_design_on(
        session.host.as_ref(),
        spec,
        LAUNCH_TIMEOUT,
        &spawn_with_start,
        &parent_of,
        &pgrp_of,
        &stop_tree,
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn start_for_design_on(
    host: &dyn LinuxHost,
    spec: &LaunchSpec,
    timeout: Duration,
    spawn: &dyn Fn(&[String], &Path) -> Result<(u32, Option<u64>), String>,
    parent_of: &dyn Fn(u32) -> Option<u32>,
    pgrp_of: &dyn Fn(u32) -> Option<u32>,
    stop: &dyn Fn(u32, Option<u64>),
) -> Result<Started, LaunchError> {
    let before: Vec<WindowId> = host
        .list()
        .map_err(|e| match e {
            HostError::Unavailable(why) => LaunchError::Unsupported(why),
            other => LaunchError::Spawn(format!("Cannot list desktop windows: {other}")),
        })?
        .into_iter()
        .map(|w| w.id)
        .collect();

    let mut argv = Vec::with_capacity(1 + spec.args.len());
    argv.push(spec.command.clone());
    argv.extend(spec.args.iter().cloned());

    let (pid, born) = spawn(&argv, &spec.cwd).map_err(LaunchError::Spawn)?;
    let found = wait_for_window(host, Instant::now() + timeout, |windows| {
        let mut in_tree = |wpid: u32| {
            wpid != 0 && (descends_from(wpid, pid, parent_of) || pgrp_of(wpid) == Some(pid))
        };
        pick_custom_window(&before, windows, "", &mut in_tree)
    });
    match found {
        Some(hwnd) => Ok(Started {
            pid,
            hwnd,
            start_time: born,
        }),
        None => {
            stop(pid, born);
            Err(LaunchError::NoWindow(format!(
                "`{}` started but showed no window within {} s; it was stopped",
                spec.command,
                timeout.as_secs()
            )))
        }
    }
}

/// What `Session::snapshot` needs from `Panel` before releasing the lock to call `host.capture`.
#[derive(Debug, Clone, Copy)]
pub(crate) enum SnapshotTarget {
    Visible {
        window: WindowId,
        placed: Placed,
        dock: PhysicalRect,
    },
    /// Active hosted window that is currently hidden (not fullscreen): captured whole.
    Hidden { window: WindowId },
}

pub(crate) fn snapshot_target(panel: &Panel) -> Option<SnapshotTarget> {
    let applied = panel.applied;
    if applied.suspended {
        return None;
    }
    if let (Some(window), Some(placed), Some(dock)) = (applied.hwnd, applied.placed, applied.rect) {
        if applied.visible {
            return Some(SnapshotTarget::Visible {
                window,
                placed,
                dock,
            });
        }
    }
    let active = panel.registry.active_id()?;
    let window = panel
        .registry
        .entries()
        .iter()
        .find(|e| e.id == active)?
        .hwnd;
    Some(SnapshotTarget::Hidden { window })
}

/// Captures `target` through `LinuxHost::capture`, cropping to the visible clip box when shown or
/// returning the full window frame when hidden.
pub(crate) fn capture_target(
    host: &dyn LinuxHost,
    target: SnapshotTarget,
) -> Result<Vec<u8>, String> {
    let window = match target {
        SnapshotTarget::Visible { window, .. } | SnapshotTarget::Hidden { window } => window,
    };
    let frame = host.capture(window).map_err(|e| e.to_string())?;
    let (clip, offset) = match target {
        SnapshotTarget::Visible { placed, dock, .. } => (
            placed.clip,
            snapshot_offset(placed.outer, placed.clip, dock),
        ),
        SnapshotTarget::Hidden { .. } => (
            PhysicalRect {
                x: 0,
                y: 0,
                width: frame.width,
                height: frame.height,
            },
            (0, 0),
        ),
    };
    let (w, h, mut pixels) =
        crop_bgra(&frame.pixels, frame.width, frame.height, clip).ok_or("Nothing to capture")?;
    if looks_blank(&pixels) {
        return Err("Capture was blank".to_owned());
    }
    for px in pixels.chunks_exact_mut(4) {
        px[3] = 255;
    }
    Ok(snapshot_bytes(w as u32, h as u32, offset, &pixels))
}
