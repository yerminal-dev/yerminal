use super::*;

#[test]
fn device_units_are_passed_through() {
    let r = rect(3, 5, 7, 9);
    assert_eq!(to_host(r, Units::Device, 2.0), r);
    assert_eq!(to_device(r, Units::Device, 2.0), r);
}

#[test]
fn logical_units_are_scaled_by_edges() {
    // Two boxes that touch still touch after rounding.
    let left = to_host(rect(0, 0, 101, 10), Units::Logical, 1.5);
    let right = to_host(rect(101, 0, 101, 10), Units::Logical, 1.5);
    assert_eq!(left.x + left.width, right.x);
    assert_eq!(
        to_device(rect(10, 20, 30, 40), Units::Logical, 2.0),
        rect(20, 40, 60, 80)
    );
}

#[test]
fn an_unusable_scale_counts_as_one() {
    for scale in [0.0, -1.0, f64::NAN, f64::INFINITY] {
        let r = rect(1, 2, 3, 4);
        assert_eq!(to_host(r, Units::Logical, scale), r);
    }
}

#[test]
fn the_shared_selection_picks_the_new_ordinary_window() {
    let (host, _session) = start(POLL);
    let mut dialog = window(200, rect(0, 0, 10, 10));
    dialog.normal = false;
    let mine = std::process::id();
    let exe = std::env::current_exe().unwrap();
    let mut fresh = window(201, rect(0, 0, 10, 10));
    (dialog.pid, fresh.pid) = (mine, mine);
    host.desk().windows.extend([dialog, fresh]);
    let before = [MAIN, APP, OTHER];
    let pick = |windows: &[TopWindow]| {
        pick_new_window(&before, windows, "browser", "App", &exe.to_string_lossy())
    };
    let found = launch::wait_for_window(host.as_ref(), Instant::now(), pick);
    assert_eq!(found, Some(201));
}

#[test]
fn waiting_for_a_window_ends_at_the_deadline() {
    let (host, _session) = start(POLL);
    let found = launch::wait_for_window(host.as_ref(), Instant::now(), |_| None);
    assert_eq!(found, None);
}
