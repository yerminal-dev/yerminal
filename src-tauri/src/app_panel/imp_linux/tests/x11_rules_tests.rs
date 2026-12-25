use super::x11::rules::*;
use super::*;

const TITLE: Insets = Insets {
    left: 2,
    top: 30,
    right: 2,
    bottom: 2,
};
const SHADOW: Insets = Insets {
    left: 20,
    top: 16,
    right: 20,
    bottom: 24,
};

#[test]
fn the_frame_includes_the_title_bar_and_leaves_out_the_shadow() {
    let client = rect(100, 100, 300, 200);
    let decorated = margins(Some(TITLE), None);
    assert_eq!(frame_of(client, decorated), rect(98, 70, 304, 232));
    let shadowed = margins(None, Some(SHADOW));
    assert_eq!(frame_of(client, shadowed), rect(120, 116, 260, 160));
    for m in [decorated, shadowed] {
        assert_eq!(client_of(frame_of(client, m), m), client);
    }
}

#[test]
fn a_client_never_gets_an_empty_size() {
    let client = client_of(rect(0, 0, 3, 10), margins(Some(TITLE), None));
    assert_eq!((client.width, client.height), (1, 1));
}

#[test]
fn extents_come_as_left_right_top_bottom() {
    assert_eq!(extents(&[2, 2, 30, 2]), Some(TITLE));
    assert_eq!(extents(&[2, 2, 30]), None);
    assert_eq!(extents(&[u32::MAX, 0, 0, 0]), None);
}

#[test]
fn the_clip_moves_from_the_frame_to_the_client() {
    let size = (300, 200);
    let decorated = margins(Some(TITLE), None);
    assert_eq!(
        client_clip(rect(0, 0, 304, 232), decorated, size),
        Some(rect(0, 0, 300, 200))
    );
    assert_eq!(
        client_clip(rect(0, 50, 152, 100), decorated, size),
        Some(rect(0, 20, 150, 100))
    );
    // The shadow is outside the frame, so it goes even when the whole frame shows.
    assert_eq!(
        client_clip(rect(0, 0, 260, 160), margins(None, Some(SHADOW)), size),
        Some(rect(20, 16, 260, 160))
    );
    assert_eq!(
        client_clip(rect(400, 0, 10, 10), Insets::default(), size),
        None
    );
}

#[test]
fn only_a_clip_that_removes_exactly_the_title_switches_it_off() {
    let window = rect(600, 70, 400, 630);
    assert!(cuts_title(window, rect(0, 30, 400, 600), TITLE));
    assert!(!cuts_title(window, rect(0, 0, 400, 630), TITLE));
    assert!(!cuts_title(window, rect(0, 30, 200, 600), TITLE));
    assert!(!cuts_title(window, rect(0, 45, 400, 585), TITLE));
    assert!(!cuts_title(window, rect(0, 0, 400, 630), Insets::default()));
}

#[test]
fn switching_the_title_off_keeps_the_other_hints() {
    assert_eq!(undecorated(None), [2, 0, 0, 0, 0]);
    assert_eq!(undecorated(Some(&[1, 5, 1, 0, 0])), [3, 5, 0, 0, 0]);
}

#[test]
fn dialogs_and_special_windows_are_not_normal() {
    const NORMAL: u32 = 7;
    let ids = (50, 1);
    assert!(is_normal(&[], NORMAL, None, false, ids));
    assert!(is_normal(&[99, NORMAL], NORMAL, None, false, ids));
    assert!(is_normal(&[NORMAL], NORMAL, Some(1), false, ids));
    assert!(!is_normal(&[99], NORMAL, None, false, ids));
    assert!(!is_normal(&[NORMAL], NORMAL, Some(51), false, ids));
    assert!(!is_normal(&[NORMAL], NORMAL, None, true, ids));
}

#[test]
fn the_hidden_state_wins_over_wm_state() {
    assert!(is_minimized(Some(true), Some(1)));
    assert!(!is_minimized(Some(false), Some(ICONIC)));
    assert!(is_minimized(None, Some(ICONIC)));
    assert!(!is_minimized(None, None));
}

#[test]
fn the_class_is_the_instance_that_holds_the_address() {
    let names = |value: &[u8]| {
        let (instance, class) = class_names(value);
        [instance, class]
    };
    assert_eq!(
        names(b"app.example.com__work\0Browser\0"),
        ["app.example.com__work", "Browser"]
    );
    assert_eq!(
        names(b"music.youtube.com\0Brave-browser\0"),
        ["music.youtube.com", "Brave-browser"]
    );
    assert_eq!(names(b"\0Browser\0"), ["Browser", "Browser"]);
    assert_eq!(names(b"editor"), ["editor", ""]);
    assert_eq!(names(b""), ["", ""]);
}

fn seen() -> Seen {
    Seen {
        moving: false,
        last: rect(0, 0, 100, 100),
        asked: None,
        since_asked: None,
    }
}

#[test]
fn a_drag_is_a_change_under_a_held_button() {
    let moved = rect(5, 0, 100, 100);
    assert!(seen().drags(moved, true));
    assert!(!seen().drags(moved, false));
    assert!(!seen().drags(seen().last, true));
}

#[test]
fn a_drag_lasts_until_the_button_is_released() {
    let dragged = Seen {
        moving: true,
        ..seen()
    };
    assert!(dragged.suspicious(dragged.last));
    assert!(dragged.drags(dragged.last, true));
    assert!(!dragged.drags(dragged.last, false));
}

#[test]
fn the_answer_to_a_placement_is_no_drag() {
    let to = rect(5, 0, 100, 100);
    let asked = Seen {
        asked: Some(to),
        since_asked: Some(Duration::from_secs(9)),
        ..seen()
    };
    assert!(!asked.drags(to, true));
    // It took another size, right after it was asked.
    let answered = rect(5, 0, 120, 100);
    assert!(asked.drags(answered, true));
    let fresh = Seen {
        since_asked: Some(Duration::from_millis(40)),
        ..asked
    };
    assert!(!fresh.drags(answered, true));
}

#[test]
fn a_part_is_pasted_at_its_place() {
    let image = paste(&[1, 1, 1, 1, 2, 2, 2, 2], rect(1, 0, 1, 2), (2, 2));
    assert_eq!(image, [0, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0, 2, 2, 2, 2]);
}

#[test]
fn only_a_window_with_others_in_between_takes_the_way_around() {
    let order = [1, 2, 3];
    assert!(apart(&order, 1, 3, false));
    assert!(apart(&order, 3, 1, true));
    // Next to it already, or on the other side.
    assert!(!apart(&order, 2, 3, false));
    assert!(!apart(&order, 3, 2, true));
    assert!(!apart(&order, 3, 1, false));
    assert!(!apart(&order, 1, 3, true));
    assert!(!apart(&order, 9, 1, true));
}

#[test]
fn the_title_comes_back_even_without_hints_of_the_program() {
    assert_eq!(redecorated(None), [2, 0, 1, 0, 0]);
    // Hints about something else are kept.
    assert_eq!(redecorated(Some(&[1, 7, 0, 0, 0])), [3, 7, 1, 0, 0]);
    // The program has a wish of its own.
    assert_eq!(redecorated(Some(&[2, 0, 4, 0, 0])), [2, 0, 4, 0, 0]);
}
