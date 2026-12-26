use super::*;

#[test]
fn a_new_window_is_shown_then_placed_on_the_dock_box() {
    let (host, session) = start(POLL);
    host_window(&session, "a", APP);
    let calls = host.calls();
    assert_eq!(
        calls[..3],
        [
            Call::Attach(APP),
            Call::Visible(APP, true),
            Call::Place(APP, at(DOCK))
        ]
    );
}

#[test]
fn an_idle_pass_makes_no_calls() {
    for profile in [POLL, HOST] {
        let (host, session) = start(profile);
        host_window(&session, "a", APP);
        host.calls();
        for _ in 0..3 {
            session.apply_now();
            settle(&session);
        }
        assert_eq!(host.calls(), []);
    }
}

#[test]
fn a_moved_main_window_is_followed_only_for_hosts_that_do_not() {
    for (profile, expected) in [(POLL, vec![Call::Place(APP, at(DOCK))]), (HOST, vec![])] {
        let (host, session) = start(profile);
        host_window(&session, "a", APP);
        host.calls();
        host.change(MAIN, |w| w.frame.x += 25);
        if profile == HOST {
            host.change(APP, |w| w.frame.x += 25);
        }
        settle(&session);
        session.apply_now();
        assert_eq!(host.calls(), expected);
    }
}

#[test]
fn logical_hosts_get_scaled_rectangles() {
    let (host, session) = start(HOST);
    host_window(&session, "a", APP);
    host.calls();
    session.place(view(rect(600, 100, 400, 600), 2.0), 1);
    let calls = host.calls();
    assert_eq!(calls, [Call::Place(APP, at(rect(300, 50, 200, 300)))]);
}

#[test]
fn the_caption_is_cut_away_and_followed() {
    let (host, session) = start(POLL);
    host.change(APP, |w| w.caption = 30);
    host_window(&session, "a", APP);
    let cropped = |band: i32| {
        Call::Place(
            APP,
            Placement::At {
                window: rect(600, 100 - band, 400, 600 + band),
                clip: rect(0, band, 400, 600),
            },
        )
    };
    assert!(host.calls().contains(&cropped(30)));
    host.change(APP, |w| w.caption = 50);
    session.apply_now();
    assert_eq!(host.calls(), [cropped(50)]);
}

#[test]
fn switching_tabs_minimizes_the_other_window() {
    let (host, session) = start(HOST);
    host_window(&session, "a", APP);
    host_window(&session, "b", OTHER);
    host.calls();
    session.activate("a", view(DOCK, 1.0)).unwrap();
    assert_eq!(
        host.calls(),
        [
            Call::Visible(OTHER, false),
            Call::Visible(APP, true),
            Call::Place(APP, at(DOCK))
        ]
    );
}

#[test]
fn hiding_minimizes_and_showing_brings_the_window_back() {
    let (host, session) = start(HOST);
    host_window(&session, "a", APP);
    host.calls();
    session.set_visible(false, 1);
    assert_eq!(host.calls(), [Call::Visible(APP, false)]);
    session.set_visible(true, 2);
    assert_eq!(
        host.calls(),
        [Call::Visible(APP, true), Call::Place(APP, at(DOCK))]
    );
    // A late older request changes nothing.
    session.set_visible(false, 1);
    assert_eq!(host.calls(), []);
}

#[test]
fn a_window_the_user_minimized_stays_so_until_its_tab_is_clicked() {
    let (host, session) = start(POLL);
    host_window(&session, "a", APP);
    settle(&session);
    host.calls();
    host.change(APP, |w| w.minimized = true);
    session.apply_now();
    session.apply_now();
    assert_eq!(host.calls(), []);
    session.activate("a", view(DOCK, 1.0)).unwrap();
    assert_eq!(
        host.calls()[..2],
        [Call::Visible(APP, true), Call::Place(APP, at(DOCK))]
    );
}

#[test]
fn a_minimized_main_window_hides_the_app_for_polling_hosts() {
    let (host, session) = start(POLL);
    host_window(&session, "a", APP);
    host.calls();
    host.change(MAIN, |w| w.minimized = true);
    session.apply_now();
    assert_eq!(host.calls(), [Call::Visible(APP, false)]);
}

#[test]
fn full_screen_is_left_alone_and_placed_again_afterwards() {
    let (host, session) = start(HOST);
    host_window(&session, "a", APP);
    settle(&session);
    host.calls();
    host.change(APP, |w| w.fullscreen = true);
    session.apply_now();
    session.apply_now();
    assert_eq!(host.calls(), [Call::Place(APP, Placement::Unbound)]);
    host.change(APP, |w| w.fullscreen = false);
    session.apply_now();
    assert_eq!(host.calls(), [Call::Place(APP, at(DOCK))]);
}

#[test]
fn a_locked_window_the_user_moved_goes_back() {
    let (host, session) = start(HOST);
    host_window(&session, "a", APP);
    settle(&session);
    session.apply_now();
    host.calls();
    host.change(APP, |w| w.frame.x -= 120);
    session.apply_now();
    assert_eq!(host.calls(), [Call::Place(APP, at(DOCK))]);
}

/// The user takes a locked window by its own title strip, right after a placement and long after.
#[test]
fn a_locked_window_the_user_dragged_goes_back_when_it_is_let_go() {
    for settled in [false, true] {
        let (host, session) = start(HOST);
        host_window(&session, "a", APP);
        if settled {
            settle(&session);
            session.apply_now();
        }
        host.calls();
        // Moved and made smaller, which is not the window's own ratio.
        host.change(APP, |w| {
            (w.moving, w.frame) = (true, rect(350, 240, 380, 500));
        });
        session.apply_now();
        settle(&session);
        session.apply_now();
        assert_eq!(host.calls(), [], "it is left alone while it is dragged");
        assert!(!session.settle_due());
        host.change(APP, |w| w.moving = false);
        session.apply_now();
        assert_eq!(host.calls(), [Call::Place(APP, at(DOCK))]);
        settle(&session);
        session.apply_now();
        assert_eq!(host.calls(), []);
    }
}

/// A host that is polled has no say in who wins: nothing changes for it.
#[test]
fn a_polled_locked_window_is_put_back_during_the_drag() {
    let (host, session) = start(POLL);
    host_window(&session, "a", APP);
    settle(&session);
    session.apply_now();
    host.calls();
    host.change(APP, |w| (w.moving, w.frame.x) = (true, w.frame.x - 120));
    session.apply_now();
    assert_eq!(host.calls().len(), 1);
}

#[test]
fn a_window_with_a_minimum_size_is_not_asked_forever() {
    let (host, session) = start(HOST);
    host.desk().size_answer = Some(|r| PhysicalRect { width: 500, ..r });
    host_window(&session, "a", APP);
    host.calls();
    for _ in 0..3 {
        settle(&session);
        session.apply_now();
    }
    assert_eq!(host.calls(), []);
}

#[test]
fn a_window_that_keeps_its_ratio_is_fitted_once() {
    let (host, session) = start(HOST);
    // Always as wide as high.
    host.desk().size_answer = Some(|r| {
        let side = r.width.min(r.height);
        rect(r.x, r.y, side, side)
    });
    host_window(&session, "a", APP);
    host.calls();
    for _ in 0..3 {
        settle(&session);
        session.apply_now();
    }
    assert_eq!(
        host.calls(),
        [Call::Place(APP, at(rect(600, 200, 400, 400)))]
    );
}

#[test]
fn dragging_a_free_window_only_clips_it_and_its_end_is_remembered() {
    let (host, session) = start(HOST);
    host_window(&session, "a", APP);
    session.set_mode("a", true, view(DOCK, 1.0)).unwrap();
    session.place(view(rect(600, 100, 400, 600), 1.0), 1);
    host.calls();
    // Dragged 100 px over the left edge of the dock box.
    host.change(APP, |w| {
        (w.moving, w.frame) = (true, rect(550, 140, 300, 300));
    });
    session.apply_now();
    session.apply_now();
    assert_eq!(
        host.calls(),
        [Call::Place(APP, Placement::Clip(rect(100, 0, 200, 300)))]
    );
    host.change(APP, |w| w.moving = false);
    session.apply_now();
    assert_eq!(
        host.calls(),
        [Call::Place(APP, at(rect(600, 100, 300, 300)))]
    );
    assert_eq!(session.lock_panel().free_dirty, ["a"]);
    let kept = session.current_mode("a").flatten().unwrap();
    assert_eq!(PhysicalRect::from(kept), rect(0, 0, 300, 300));
}

#[test]
fn stacking_is_repaired_only_while_yerminal_or_the_app_is_in_use() {
    let (host, session) = start(POLL);
    host_window(&session, "a", APP);
    host.calls();
    host.desk().windows.insert(1, window(300, rect(0, 0, 9, 9)));
    host.desk().active = Some(300);
    session.apply_now();
    assert_eq!(host.calls(), []);
    host.desk().active = Some(MAIN);
    session.apply_now();
    let above = ZAction::AppAboveMain { after: Some(300) };
    assert_eq!(host.calls(), [Call::Restack(APP, above)]);
    host.desk().active = Some(APP);
    session.apply_now();
    assert_eq!(host.calls(), [Call::Restack(APP, ZAction::MainBelowApp)]);
}

#[test]
fn a_silent_desktop_keeps_the_request_for_later() {
    let (host, session) = start(HOST);
    host_window(&session, "a", APP);
    settle(&session);
    host.change(APP, |w| w.minimized = true);
    session.apply_now();
    host.calls();
    session.lock_panel().restore = true;
    host.desk().list_fails = true;
    session.apply_now();
    assert_eq!(host.calls(), []);
    host.desk().list_fails = false;
    session.apply_now();
    assert_eq!(host.calls()[0], Call::Visible(APP, true));
}

#[test]
fn a_failed_placement_is_tried_again_but_not_on_every_tick() {
    let (host, session) = start(POLL);
    host.desk().place_fails = true;
    host_window(&session, "a", APP);
    host.calls();
    session.apply_now();
    assert_eq!(host.calls(), []);
    host.desk().place_fails = false;
    settle(&session);
    session.apply_now();
    assert_eq!(host.calls(), [Call::Place(APP, at(DOCK))]);
}
