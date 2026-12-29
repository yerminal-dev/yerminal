use super::design_launch::{available_for, start_for_design_on};
use super::*;
use crate::design::launch::{LaunchError, LaunchSpec, Started};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

fn spec(command: &str) -> LaunchSpec {
    LaunchSpec {
        command: command.to_owned(),
        args: vec!["--flag".to_owned()],
        cwd: PathBuf::from("/tmp"),
    }
}

#[test]
fn availability_allows_x11_and_ready_gnome_only() {
    assert_eq!(available_for(&SessionKind::X11, false), Ok(()));
    assert_eq!(available_for(&SessionKind::GnomeWayland, true), Ok(()));

    let not_ready = available_for(&SessionKind::GnomeWayland, false).unwrap_err();
    assert!(not_ready.contains("GNOME extension"), "{not_ready}");

    let kde = available_for(
        &SessionKind::Unsupported(Unsupported::WaylandDesktop("KDE".into())),
        true,
    )
    .unwrap_err();
    assert!(kde.contains("KDE"), "{kde}");

    let headless =
        available_for(&SessionKind::Unsupported(Unsupported::NoDisplay), true).unwrap_err();
    assert!(headless.contains("No graphical session"), "{headless}");
}

#[test]
fn start_for_design_finds_descendant_and_pgrp_windows_ignoring_others() {
    let (host, _session) = start(POLL);
    let mut existing = window(200, rect(0, 0, 200, 200));
    existing.pid = 4200;
    host.desk().windows.push(existing);

    let host_for_spawn = Arc::clone(&host);
    let res = start_for_design_on(
        host.as_ref(),
        &spec("/usr/bin/demo"),
        Duration::from_millis(300),
        &move |argv, _cwd| {
            assert_eq!(argv, ["/usr/bin/demo", "--flag"]);
            // Unrelated new window must be ignored.
            let mut foreign = window(201, rect(0, 0, 300, 200));
            foreign.pid = 9999;
            // Grandchild window of our launch (pid 4202 -> parent 4201 -> 4200).
            let mut ours = window(202, rect(0, 0, 400, 300));
            ours.pid = 4202;
            let mut desk = host_for_spawn.desk();
            desk.windows.push(foreign);
            desk.windows.push(ours);
            Ok((4200, Some(100)))
        },
        &|pid| match pid {
            4202 => Some(4201),
            4201 => Some(4200),
            _ => None,
        },
        &|_| None,
        &|_, _| panic!("stop must not run on success"),
    );
    assert_eq!(
        res,
        Ok(Started {
            pid: 4200,
            hwnd: 202,
            start_time: Some(100),
        })
    );

    // Orphaned child whose parent exited (ppid = 1) is still matched via process group,
    // and the wrapper's spawn-time `born` value is carried through `Started`.
    let host_for_pgrp = Arc::clone(&host);
    let res = start_for_design_on(
        host.as_ref(),
        &spec("/usr/bin/launcher"),
        Duration::from_millis(300),
        &move |_, _| {
            let mut orphan = window(203, rect(0, 0, 400, 300));
            orphan.pid = 5101;
            host_for_pgrp.desk().windows.push(orphan);
            Ok((5100, Some(200)))
        },
        &|_| Some(1),
        &|pid| (pid == 5101).then_some(5100),
        &|_, _| panic!("stop must not run on success"),
    );
    assert_eq!(
        res,
        Ok(Started {
            pid: 5100,
            hwnd: 203,
            start_time: Some(200),
        })
    );
}

#[test]
fn start_for_design_reports_spawn_and_timeout_errors_and_stops_tree() {
    let (host, _session) = start(POLL);
    let err = start_for_design_on(
        host.as_ref(),
        &spec("missing-bin"),
        Duration::from_millis(50),
        &|_, _| Err("not found".into()),
        &|_| None,
        &|_| None,
        &|_, _| panic!("nothing started"),
    );
    assert_eq!(err, Err(LaunchError::Spawn("not found".into())));

    let stopped = Mutex::new(None);
    let err = start_for_design_on(
        host.as_ref(),
        &spec("silent-app"),
        Duration::from_millis(30),
        &|_, _| Ok((7777, Some(9876))),
        &|_| None,
        &|_| None,
        &|pid, born| *stopped.lock().unwrap() = Some((pid, born)),
    );
    assert!(matches!(err, Err(LaunchError::NoWindow(_))), "{err:?}");
    assert_eq!(*stopped.lock().unwrap(), Some((7777, Some(9876))));
}

struct UnavailableHost;

impl LinuxHost for UnavailableHost {
    fn profile(&self) -> HostProfile {
        HOST
    }
    fn list(&self) -> Result<Vec<WindowInfo>, HostError> {
        Err(HostError::Unavailable("extension off".into()))
    }
    fn attach(&self, _: WindowId, _: WindowId) -> Result<PhysicalRect, HostError> {
        unreachable!()
    }
    fn place(&self, _: WindowId, _: &Placement) -> Result<PhysicalRect, HostError> {
        unreachable!()
    }
    fn visible(&self, _: WindowId, _: bool) -> Result<(), HostError> {
        unreachable!()
    }
    fn capture(&self, _: WindowId) -> Result<Frame, HostError> {
        unreachable!()
    }
    fn close(&self, _: WindowId) -> Result<(), HostError> {
        unreachable!()
    }
    fn release(&self, _: WindowId, _: PhysicalRect) -> Result<(), HostError> {
        unreachable!()
    }
    fn active(&self) -> Result<Option<WindowId>, HostError> {
        unreachable!()
    }
}

#[test]
fn start_for_design_refuses_unavailable_host_before_spawning() {
    let spawned = AtomicBool::new(false);
    let err = start_for_design_on(
        &UnavailableHost,
        &spec("demo"),
        Duration::from_millis(50),
        &|_, _| {
            spawned.store(true, Ordering::SeqCst);
            Ok((1, Some(1)))
        },
        &|_| None,
        &|_| None,
        &|_, _| {},
    );
    assert_eq!(err, Err(LaunchError::Unsupported("extension off".into())));
    assert!(!spawned.load(Ordering::SeqCst));
}

#[test]
fn snapshot_captures_hidden_hosted_window_through_host() {
    let (_host, session) = start(HOST);
    assert!(session.snapshot().is_err());
    host_window(&session, "a", APP);
    session.set_visible(false, 1);
    assert!(!session.lock_panel().applied.visible);
    // Even while hidden, snapshot falls back to LinuxHost::capture on the active hosted window.
    let bytes = session.snapshot().unwrap();
    let width = u32::from_le_bytes(bytes[0..4].try_into().unwrap());
    let height = u32::from_le_bytes(bytes[4..8].try_into().unwrap());
    assert!(width > 0 && height > 0);
    assert_eq!(bytes[8..16], [0; 8]);
    assert_eq!(bytes[16..20], [3, 2, 1, 255]);
}
