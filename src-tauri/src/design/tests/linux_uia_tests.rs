use std::cell::Cell;
use std::collections::HashMap;
use std::time::{Duration, Instant};

use atspi::Role;

use super::fake::FakeHost;
use super::uia_tests::SCANS;
use crate::app_panel::Units;
use crate::design::model::Rect01;
use crate::design::uia::chrome::chrome_parts;
use crate::design::uia::linux::{
    pick_apps, pick_toplevel, uia_control_type, walk_toplevel, AppCandidate, AtspiSource,
    CoordTransform, NodeRef, RawNode, ToplevelCandidate,
};
use crate::design::uia::tree::{fraction_of, role_name, visible_frame, Limits, ScreenRect};
use crate::design::uia::{element_at_core, scan_core, RawScan, ADAPTER_NONE, ADAPTER_UIA};

struct FakeAtspi {
    nodes: HashMap<NodeRef, RawNode>,
    children: HashMap<NodeRef, Vec<NodeRef>>,
    pokes: Cell<usize>,
    /// Populates `lazy_children` into `lazy_parent` after `pokes >= reveal_on_poke`.
    lazy: Option<(NodeRef, Vec<NodeRef>, usize)>,
}

impl FakeAtspi {
    fn new() -> Self {
        Self {
            nodes: HashMap::new(),
            children: HashMap::new(),
            pokes: Cell::new(0),
            lazy: None,
        }
    }

    fn node(
        &mut self,
        path: &str,
        role: Role,
        name: &str,
        id: &str,
        extents: Option<(i32, i32, i32, i32)>,
    ) -> NodeRef {
        let key = (":1.1".to_owned(), path.to_owned());
        self.nodes.insert(
            key.clone(),
            RawNode {
                role,
                name: name.into(),
                id: id.into(),
                extents,
            },
        );
        key
    }

    fn add_child(&mut self, parent: &NodeRef, child: &NodeRef) {
        self.children
            .entry(parent.clone())
            .or_default()
            .push(child.clone());
    }
}

impl AtspiSource for FakeAtspi {
    fn children(&self, node: &NodeRef) -> Vec<NodeRef> {
        if let Some((parent, kids, needed)) = &self.lazy {
            if parent == node && self.pokes.get() >= *needed {
                return kids.clone();
            }
        }
        self.children.get(node).cloned().unwrap_or_default()
    }

    fn raw_props(&self, node: &NodeRef) -> RawNode {
        self.nodes.get(node).cloned().unwrap_or(RawNode {
            role: Role::Unknown,
            name: String::new(),
            id: String::new(),
            extents: None,
        })
    }

    fn poke(&self, _node: &NodeRef) {
        self.pokes.set(self.pokes.get() + 1);
    }
}

fn rect(left: i32, top: i32, right: i32, bottom: i32) -> ScreenRect {
    ScreenRect {
        left,
        top,
        right,
        bottom,
    }
}

fn toplevel(name: &str, size: Option<(i32, i32)>, role: Role, visible: bool) -> ToplevelCandidate {
    ToplevelCandidate {
        name: name.into(),
        size,
        role,
        visible,
    }
}

#[test]
fn role_table_maps_atspi_roles_to_uia_names() {
    let cases = [
        (Role::Button, "button"),
        (Role::ToggleButton, "button"),
        (Role::CheckBox, "check_box"),
        (Role::ComboBox, "combo_box"),
        (Role::Entry, "edit"),
        (Role::PasswordText, "edit"),
        (Role::Link, "hyperlink"),
        (Role::Image, "image"),
        (Role::ListItem, "list_item"),
        (Role::List, "list"),
        (Role::Menu, "menu"),
        (Role::MenuBar, "menu_bar"),
        (Role::MenuItem, "menu_item"),
        (Role::ProgressBar, "progress_bar"),
        (Role::RadioButton, "radio_button"),
        (Role::ScrollBar, "scroll_bar"),
        (Role::Slider, "slider"),
        (Role::SpinButton, "spinner"),
        (Role::StatusBar, "status_bar"),
        (Role::PageTabList, "tab"),
        (Role::PageTab, "tab_item"),
        (Role::Label, "text"),
        (Role::Static, "text"),
        (Role::Heading, "text"),
        (Role::ToolBar, "tool_bar"),
        (Role::ToolTip, "tool_tip"),
        (Role::Tree, "tree"),
        (Role::TreeItem, "tree_item"),
        (Role::Grouping, "group"),
        (Role::DocumentWeb, "document"),
        (Role::PushButtonMenu, "split_button"),
        (Role::Frame, "window"),
        (Role::Panel, "pane"),
        (Role::Header, "header"),
        (Role::ColumnHeader, "header_item"),
        (Role::Table, "table"),
        (Role::TitleBar, "title_bar"),
        (Role::Separator, "separator"),
        (Role::Unknown, "custom"),
    ];
    for (role, expected) in cases {
        assert_eq!(role_name(uia_control_type(role)), expected, "{role:?}");
    }
}

#[test]
fn coord_transform_handles_scale_origin_csd_shadows_and_ssd_client_area() {
    let tf = CoordTransform::from_window(
        (1600, 1200),
        2.0,
        Units::Logical,
        0,
        Some((0, 0, 800, 600)),
        &[],
    );
    assert_eq!(tf.convert((10, 20, 100, 40)), Some(rect(20, 40, 220, 120)));

    let dev = CoordTransform::from_window(
        (1200, 900),
        1.5,
        Units::Logical,
        0,
        Some((0, 0, 1200, 900)),
        &[],
    );
    assert_eq!(dev.convert((10, 20, 100, 40)), Some(rect(10, 20, 110, 60)));

    // Measured GTK3 reparented SSD (`_NET_FRAME_EXTENTS = [4, 4, 32, 4]`): toplevel origin is
    // `(-4, -32)` and size matches outer `(408, 336)`; client button at `(0, 0)` maps to `(4, 32)`.
    let gtk3_ssd = CoordTransform::from_window(
        (408, 336),
        1.0,
        Units::Device,
        32,
        Some((-4, -32, 408, 336)),
        &[],
    );
    assert_eq!(
        gtk3_ssd.convert((0, 0, 400, 300)),
        Some(rect(4, 32, 404, 332))
    );

    // Measured GTK4 reparented SSD (`_NET_FRAME_EXTENTS = [4, 4, 32, 4]`): AT-SPI reports
    // client-area extents `(0, 0, 400, 300)` while visible frame is `(408, 336)`.
    let gtk4_ssd = CoordTransform::from_window(
        (408, 336),
        1.0,
        Units::Device,
        32,
        Some((0, 0, 400, 300)),
        &[],
    );
    assert_eq!(
        gtk4_ssd.convert((0, 0, 400, 300)),
        Some(rect(4, 32, 404, 332))
    );
    // Same SSD shift works when caption is 0 (inferred from height/width difference).
    let ssd_inferred = CoordTransform::from_window(
        (408, 336),
        1.0,
        Units::Device,
        0,
        Some((0, 0, 400, 300)),
        &[],
    );
    assert_eq!(
        ssd_inferred.convert((0, 0, 400, 300)),
        Some(rect(4, 32, 404, 332))
    );

    let kids = [(26, 23, 800, 40), (26, 63, 800, 560)];
    let csd = CoordTransform::from_window(
        (1600, 1200),
        2.0,
        Units::Logical,
        0,
        Some((0, 0, 852, 652)),
        &kids,
    );
    assert_eq!(csd.convert((26, 23, 800, 40)), Some(rect(0, 0, 1600, 80)));

    let sym = CoordTransform::from_window(
        (800, 600),
        1.0,
        Units::Device,
        0,
        Some((0, 0, 840, 660)),
        &[],
    );
    assert_eq!(sym.convert((20, 30, 100, 50)), Some(rect(0, 0, 100, 50)));

    assert_eq!(tf.convert((0, 0, 0, 10)), None);
    assert_eq!(tf.convert((0, 0, 10, -5)), None);
    assert_eq!(tf.convert((i32::MIN, i32::MIN, 100, 100)), None);

    let frame = visible_frame(rect(0, 0, 800, 600), Some(rect(0, 44, 800, 600)));
    let el = CoordTransform::from_window(
        (800, 600),
        1.0,
        Units::Device,
        0,
        Some((0, 0, 800, 600)),
        &[],
    )
    .convert((0, 44, 400, 278))
    .unwrap();
    assert_eq!(
        fraction_of(el, frame),
        Some(Rect01 {
            x: 0.0,
            y: 0.0,
            w: 0.5,
            h: 0.5
        })
    );
}

#[test]
fn pick_apps_excludes_yerminal_and_stops_ancestor_walk_at_yerminal_and_pid1() {
    // Tree: pid 1 -> shell (50) -> yerminal (70) -> browser_main (100) -> renderer (200) -> child (300).
    let parents: HashMap<u32, u32> = [
        (50, 1),
        (70, 50),
        (100, 70),
        (200, 100),
        (300, 200),
        (400, 70), // app started directly by yerminal with accessibility OFF
        (999, 1),
    ]
    .into();
    let parent_of = |p: u32| parents.get(&p).copied();
    let apps = [
        AppCandidate { pid: Some(999) },
        AppCandidate { pid: Some(300) },
        AppCandidate { pid: Some(100) },
        AppCandidate { pid: Some(200) },
        AppCandidate { pid: Some(70) }, // yerminal itself
        AppCandidate { pid: Some(50) }, // yerminal's parent
        AppCandidate { pid: Some(1) },
        AppCandidate { pid: None },
    ];
    // Target 200: exact (3), child 300 (1), browser ancestor 100 (2); NEVER yerminal (4), its parent (5), or pid 1 (6).
    assert_eq!(pick_apps(200, 70, &apps, &parent_of), vec![3, 1, 2]);
    // App 400 started by yerminal with a11y off (not on bus): NEVER falls back to yerminal (70) or shell (50)!
    assert!(pick_apps(400, 70, &apps, &parent_of).is_empty());
    // Unrelated pid 555 gets nothing.
    assert!(pick_apps(555, 70, &apps, &parent_of).is_empty());
    // Unknown pid (0) excludes yerminal (70) and pid 1.
    assert_eq!(pick_apps(0, 70, &apps, &parent_of), vec![0, 1, 2, 3, 5, 7]);
}

#[test]
fn pick_toplevel_requires_real_match_and_title_when_pid_unknown() {
    let candidates = [
        toplevel(
            "Main Browser - Chromium",
            Some((1200, 900)),
            Role::Frame,
            true,
        ),
        toplevel("My App", Some((800, 600)), Role::Frame, true),
        toplevel("My App", Some((800, 600)), Role::ToolTip, true),
    ];
    assert_eq!(
        pick_toplevel("My App", (800, 600), 1.0, false, &candidates),
        Some(1)
    );
    assert_eq!(
        pick_toplevel("*My App", (800, 600), 1.0, false, &candidates),
        Some(1)
    );

    let same_title = [
        toplevel("Doc", Some((400, 300)), Role::Frame, true),
        toplevel("Doc", Some((800, 600)), Role::Frame, true),
    ];
    assert_eq!(
        pick_toplevel("Doc", (1600, 1200), 2.0, false, &same_title),
        Some(1)
    );

    let vis = [
        toplevel("App", Some((800, 600)), Role::Frame, false),
        toplevel("App", Some((800, 600)), Role::Frame, true),
    ];
    assert_eq!(pick_toplevel("App", (800, 600), 1.0, false, &vis), Some(1));
    assert_eq!(pick_toplevel("App", (800, 600), 1.0, false, &[]), None);

    // Neither title nor size matches -> returns None (no blind fallback).
    let unrelated = [toplevel(
        "Other Window",
        Some((1920, 1080)),
        Role::Frame,
        true,
    )];
    assert_eq!(
        pick_toplevel("My App", (400, 300), 1.0, false, &unrelated),
        None
    );

    // Unknown PID (require_title = true): NEVER accepts a foreign window on size alone!
    let same_size_foreign = [toplevel("Yerminal", Some((800, 600)), Role::Frame, true)];
    assert_eq!(
        pick_toplevel("My App", (800, 600), 1.0, true, &same_size_foreign),
        None
    );
    // Unknown PID still accepts an exact or normalized title match.
    assert_eq!(
        pick_toplevel("*My App", (800, 600), 1.0, true, &candidates),
        Some(1)
    );
}

#[test]
fn walk_respects_limits_cycles_lazy_poke_and_feeds_scan_core() {
    let mut fake = FakeAtspi::new();
    let root = fake.node("/win", Role::Frame, "Editor", "", Some((0, 0, 1000, 500)));
    let bar = fake.node("/bar", Role::TitleBar, "", "", Some((0, 0, 1000, 40)));
    let close = fake.node(
        "/close",
        Role::Button,
        "Close",
        "closeBtn",
        Some((960, 0, 40, 40)),
    );
    let pane = fake.node("/pane", Role::Panel, "", "", Some((0, 40, 1000, 460)));
    let save = fake.node(
        "/save",
        Role::Button,
        "Save",
        "saveBtn",
        Some((100, 100, 200, 50)),
    );
    fake.add_child(&root, &bar);
    fake.add_child(&bar, &close);
    fake.add_child(&root, &pane);
    fake.add_child(&pane, &save);
    fake.add_child(&pane, &root);

    let found = walk_toplevel(
        &fake,
        &root,
        (1000, 500),
        1.0,
        Units::Device,
        0,
        Limits::default(),
        Duration::ZERO,
    );
    assert_eq!(found.len(), 4);
    assert_eq!(
        (found[3].role.as_str(), found[3].path.as_str()),
        ("button", "pane/button:saveBtn")
    );

    let capped = walk_toplevel(
        &fake,
        &root,
        (1000, 500),
        1.0,
        Units::Device,
        0,
        Limits {
            max_depth: 12,
            max_elements: 2,
            deadline: None,
        },
        Duration::ZERO,
    );
    assert_eq!(capped.len(), 2);
    let expired = walk_toplevel(
        &fake,
        &root,
        (1000, 500),
        1.0,
        Units::Device,
        0,
        Limits {
            max_depth: 12,
            max_elements: 2000,
            deadline: Some(Instant::now() - Duration::from_secs(1)),
        },
        Duration::ZERO,
    );
    assert!(expired.is_empty());

    let mut lazy = FakeAtspi::new();
    let lroot = lazy.node("/w", Role::Frame, "Page", "", Some((0, 0, 800, 600)));
    let a = lazy.node("/a", Role::Button, "A", "", Some((0, 0, 100, 50)));
    let b = lazy.node("/b", Role::Button, "B", "", Some((100, 0, 100, 50)));
    let c = lazy.node("/c", Role::Button, "C", "", Some((200, 0, 100, 50)));
    lazy.lazy = Some((lroot.clone(), vec![a, b, c], 2));
    let retried = walk_toplevel(
        &lazy,
        &lroot,
        (800, 600),
        1.0,
        Units::Device,
        0,
        Limits::default(),
        Duration::from_millis(1),
    );
    assert_eq!(retried.len(), 3);

    let _one = SCANS.lock().unwrap_or_else(|p| p.into_inner());
    let host = FakeHost::new();
    let project = host.project("linux-uia").to_string_lossy().into_owned();
    let frame = rect(0, 0, 1000, 500);
    let chrome = chrome_parts(None, &found, frame);
    let raw = RawScan {
        app: "editor".into(),
        screen: "Editor".into(),
        frame,
        found,
        chrome,
    };
    let out = scan_core(&host, Some(&project), Some(raw)).unwrap();
    assert_eq!(
        (out.adapter, out.count, out.indexed),
        (ADAPTER_UIA, 4, true)
    );
    let hit = element_at_core(0.15, 0.25).unwrap();
    assert_eq!((hit.role.as_str(), hit.name.as_str()), ("button", "Save"));
    let close_hit = element_at_core(0.98, 0.04).unwrap();
    assert_eq!(close_hit.part.as_deref(), Some("window:close"));

    let shallow = RawScan {
        app: "x".into(),
        screen: "X".into(),
        frame,
        found: retried[..2].to_vec(),
        chrome: Vec::new(),
    };
    assert_eq!(
        scan_core(&host, Some(&project), Some(shallow))
            .unwrap()
            .adapter,
        ADAPTER_NONE
    );
}
