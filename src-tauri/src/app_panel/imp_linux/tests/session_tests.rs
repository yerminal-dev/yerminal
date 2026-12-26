use super::*;
use std::sync::mpsc::{channel, Receiver};

const WAIT: Duration = Duration::from_secs(5);

fn open(
    session: &Arc<Session>,
    id: &str,
    window: WindowId,
    hooks: Hooks,
) -> Result<PanelState, String> {
    let request = OpenRequest {
        id,
        custom: true,
        mode: app_panel_apps::WindowMode::default(),
        free: None,
    };
    session.open_with(request, view(DOCK, 1.0), hooks, |_| Ok(window))
}

fn reporting() -> (Hooks, Receiver<PanelState>) {
    let (tx, rx) = channel();
    let hooks = Hooks {
        changed: Box::new(move |state| {
            let _ = tx.send(state);
        }),
        moved: Box::new(|_| {}),
    };
    (hooks, rx)
}

#[test]
fn opening_an_open_app_activates_it_and_launches_nothing() {
    let (_host, session) = start(POLL);
    host_window(&session, "a", APP);
    host_window(&session, "b", OTHER);
    let request = OpenRequest {
        id: "a",
        custom: false,
        mode: app_panel_apps::WindowMode::Crop,
        free: None,
    };
    let state = session
        .open_with(request, view(DOCK, 1.0), no_hooks(), |_| {
            panic!("launched again")
        })
        .unwrap();
    assert_eq!(state.active.as_deref(), Some("a"));
    assert_eq!(state.apps, ["a", "b"]);
}

#[test]
fn a_failed_open_leaves_no_tab() {
    let (_host, session) = start(POLL);
    assert!(open(&session, "a", 999, no_hooks()).is_err());
    assert!(session.state().apps.is_empty());
}

#[test]
fn the_main_window_is_told_from_the_other_windows_of_this_process() {
    let (host, session) = start(POLL);
    let mut approval = window(2, rect(0, 0, 10, 10));
    approval.pid = std::process::id();
    host.desk().windows.insert(0, approval);
    host_window(&session, "a", APP);
    assert_eq!(session.lock_panel().main, MAIN);
}

#[test]
fn closing_asks_the_window_and_the_neighbour_takes_over() {
    let (host, session) = start(HOST);
    host_window(&session, "a", APP);
    host_window(&session, "b", OTHER);
    host.calls();
    let state = session.close("b", view(DOCK, 1.0));
    assert_eq!(state.active.as_deref(), Some("a"));
    let calls = host.calls();
    assert_eq!(calls[0], Call::Close(OTHER));
    assert!(calls.contains(&Call::Visible(APP, true)));
}

#[test]
fn a_window_that_vetoes_the_close_is_given_back() {
    let (host, session) = start(POLL);
    host.desk().vetoes_close = true;
    host_window(&session, "a", APP);
    host.calls();
    assert!(session.close_all().apps.is_empty());
    assert_eq!(
        host.calls(),
        [Call::Close(APP), Call::Release(APP, rect(5, 6, 300, 200))]
    );
}

#[test]
fn release_all_gives_every_window_back_once_even_with_a_lock_held() {
    let (host, session) = start(HOST);
    host_window(&session, "a", APP);
    host_window(&session, "b", OTHER);
    host.calls();
    let driver = session.driver.lock().unwrap();
    session.release_all(true);
    drop(driver);
    session.release_all(false);
    assert_eq!(
        host.calls(),
        [
            Call::Release(APP, rect(5, 6, 300, 200)),
            Call::Release(OTHER, rect(7, 8, 300, 200))
        ]
    );
}

#[test]
fn a_snapshot_shows_the_clipped_part_opaque() {
    let (host, session) = start(POLL);
    assert!(session.snapshot().is_err());
    host.change(APP, |w| w.caption = 30);
    host_window(&session, "a", APP);
    let bytes = session.snapshot().unwrap();
    assert_eq!(bytes[..4], 400u32.to_le_bytes());
    assert_eq!(bytes[4..8], 600u32.to_le_bytes());
    assert_eq!(bytes[8..16], [0; 8]);
    assert_eq!(bytes[16..20], [3, 2, 1, 255]);
}

#[test]
fn an_older_placement_request_is_ignored() {
    let (host, session) = start(POLL);
    host_window(&session, "a", APP);
    session.place(view(rect(500, 100, 400, 600), 1.0), 5);
    host.calls();
    session.place(view(DOCK, 1.0), 4);
    assert_eq!(host.calls(), []);
}

#[test]
fn the_polling_loop_reports_a_closed_window_and_ends() {
    let (host, session) = start(POLL);
    let (hooks, changed) = reporting();
    open(&session, "a", APP, hooks).unwrap();
    host.desk().windows.retain(|w| w.id != APP);
    assert!(changed.recv_timeout(WAIT).unwrap().apps.is_empty());
    let deadline = Instant::now() + WAIT;
    while session.lock_panel().following && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(!session.lock_panel().following);
}

#[test]
fn a_host_event_reports_a_closed_window() {
    let (host, session) = start(HOST);
    let (hooks, changed) = reporting();
    open(&session, "a", APP, hooks).unwrap();
    open(&session, "b", OTHER, no_hooks()).unwrap();
    host.desk().windows.retain(|w| w.id != OTHER);
    host.send(HostEvent::Gone(OTHER));
    assert_eq!(changed.recv_timeout(WAIT).unwrap().apps, ["a"]);
}

#[test]
fn losing_the_backend_drops_every_tab_and_allows_a_new_start() {
    let (host, session) = start(HOST);
    let (hooks, changed) = reporting();
    open(&session, "a", APP, hooks).unwrap();
    host.send(HostEvent::Lost);
    assert!(changed.recv_timeout(WAIT).unwrap().apps.is_empty());
    assert!(!session.lock_panel().following);
    assert_eq!(open(&session, "a", APP, no_hooks()).unwrap().apps, ["a"]);
}
