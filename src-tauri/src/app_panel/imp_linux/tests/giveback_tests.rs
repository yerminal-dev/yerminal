use super::super::giveback::MAX_TRIES;
use super::*;

const RELEASED: Call = Call::Release(APP, SAVED);
const SAVED: PhysicalRect = PhysicalRect {
    x: 5,
    y: 6,
    width: 300,
    height: 200,
};

fn releases(host: &FakeHost) -> usize {
    let calls = &host.desk().calls;
    calls.iter().filter(|c| **c == RELEASED).count()
}

fn until(what: &str, mut done: impl FnMut() -> bool) {
    let end = Instant::now() + Duration::from_secs(5);
    while !done() {
        assert!(Instant::now() < end, "never {what}");
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// A tab with the real follow thread, whose window refuses to close and to be given back.
fn stuck(profile: HostProfile, fails: u32, why: HostError) -> (Arc<FakeHost>, Arc<Session>) {
    let (host, session) = start(profile);
    let request = OpenRequest {
        id: "a",
        custom: false,
        mode: app_panel_apps::WindowMode::Crop,
        free: None,
    };
    session
        .open_with(request, view(DOCK, 1.0), no_hooks(), |_| Ok(APP))
        .unwrap();
    let mut desk = host.desk();
    (desk.vetoes_close, desk.release_fails) = (true, (fails, why));
    drop(desk);
    (host, session)
}

#[test]
fn the_polling_loop_goes_on_until_the_last_window_is_given_back() {
    let (host, session) = stuck(POLL, 3, HostError::NotAnswering);
    assert!(session.close("a", view(DOCK, 1.0)).apps.is_empty());
    until("ended", || !session.lock_panel().following);
    assert_eq!(releases(&host), 4);
    assert!(session.lock_leaving().is_empty());
}

#[test]
fn the_event_loop_tries_again_without_an_event() {
    let (host, session) = stuck(HOST, 1, HostError::Failed("no".to_owned()));
    session.close_all();
    assert_eq!(session.lock_leaving().len(), 1);
    until("given back", || session.lock_leaving().is_empty());
    assert_eq!(releases(&host), 2);
}

#[test]
fn a_window_that_never_goes_back_is_given_up() {
    let (host, session) = stuck(POLL, u32::MAX, HostError::NotAnswering);
    session.close_all();
    until("ended", || !session.lock_panel().following);
    assert_eq!(releases(&host), MAX_TRIES as usize);
}

#[test]
fn a_window_that_is_gone_is_not_tried_again() {
    let (host, session) = stuck(POLL, u32::MAX, HostError::Gone);
    session.close_all();
    assert!(session.lock_leaving().is_empty());
    assert_eq!(releases(&host), 1);
}

#[test]
fn the_exit_gives_waiting_windows_back_too() {
    let (host, session) = start(POLL);
    host_window(&session, "a", APP);
    host_window(&session, "b", OTHER);
    let mut desk = host.desk();
    (desk.vetoes_close, desk.release_fails.0) = (true, 1);
    drop(desk);
    session.close("a", view(DOCK, 1.0));
    host.calls();
    session.release_all(false);
    let other = Call::Release(OTHER, rect(7, 8, 300, 200));
    assert_eq!(host.calls(), [other, RELEASED]);
    session.retry_release();
    assert_eq!(host.calls(), []);
}

#[test]
fn a_waiting_window_that_is_hosted_again_is_kept() {
    let (host, session) = start(POLL);
    host_window(&session, "a", APP);
    let mut desk = host.desk();
    (desk.vetoes_close, desk.release_fails.0) = (true, 1);
    drop(desk);
    session.close("a", view(DOCK, 1.0));
    host_window(&session, "b", APP);
    host.calls();
    std::thread::sleep(session.retry_every * 2);
    session.retry_release();
    assert_eq!(releases(&host), 0);
}
