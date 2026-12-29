//! AT-SPI element reader (Linux): reads the active hosted window's element tree over the
//! accessibility bus, mapping AT-SPI roles to UIA control types and WINDOW-relative extents into
//! the hosted window's visible frame. Every bus call and the whole scan are bounded so a hung or
//! huge app never stalls yerminal.

use std::cell::RefCell;
use std::collections::HashSet;
use std::rc::Rc;
use std::time::{Duration, Instant};

use atspi::proxy::accessible::AccessibleProxyBlocking;
use atspi::proxy::bus::BusProxyBlocking;
use atspi::proxy::component::ComponentProxyBlocking;
use atspi::{CoordType, ObjectRefOwned, Role, State};
use zbus::blocking::connection::Builder;
use zbus::blocking::fdo::DBusProxy;
use zbus::blocking::Connection;
use zbus::names::BusName;
use zbus::proxy::CacheProperties;

use super::chrome::chrome_parts;
pub(crate) use super::linux_map::*;
use super::tree::{
    screen_of, visible_frame, walk, Found, Limits, NodeProps, ScreenRect, UiTree, MAX_ELEMENTS,
    MIN_ELEMENTS,
};
use super::RawScan;
use crate::app_panel::{active_window, run_bounded, ActiveWindow, Units};

const WALK_TIME: Duration = Duration::from_secs(5);
const GIVE_UP: Duration = Duration::from_secs(7);
const CALL_TIMEOUT: Duration = Duration::from_millis(500);
/// Brief pause before one retry when a lazy tree (Chromium) has not populated yet after poke.
const RETRY_WAIT: Duration = Duration::from_millis(150);

const REGISTRY_BUS: &str = "org.a11y.atspi.Registry";
const ROOT_PATH: &str = "/org/a11y/atspi/accessible/root";

/// Unique bus name and object path of an accessible object.
pub(crate) type NodeRef = (String, String);

/// Properties fetched from one AT-SPI node before role and coordinate mapping.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RawNode {
    pub role: Role,
    pub name: String,
    pub id: String,
    /// `(x, y, width, height)` in `CoordType::Window` units.
    pub extents: Option<(i32, i32, i32, i32)>,
}

/// Minimal read interface over AT-SPI; tests supply an in-memory fake.
pub(crate) trait AtspiSource {
    fn children(&self, node: &NodeRef) -> Vec<NodeRef>;
    fn raw_props(&self, node: &NodeRef) -> RawNode;
    /// Requests attributes on `node` (triggers Chromium's lazy web accessibility tree).
    fn poke(&self, _node: &NodeRef) {}
}

struct AtspiNode {
    siblings: Rc<Vec<NodeRef>>,
    index: usize,
}

/// Adapts an [`AtspiSource`] to the shared [`UiTree`] walker with sibling caching, cycle
/// protection and a hard deadline.
struct AtspiTree<'a, S: AtspiSource> {
    source: &'a S,
    transform: CoordTransform,
    deadline: Option<Instant>,
    visited: RefCell<HashSet<NodeRef>>,
}

impl<'a, S: AtspiSource> AtspiTree<'a, S> {
    fn new(
        source: &'a S,
        root: &NodeRef,
        transform: CoordTransform,
        deadline: Option<Instant>,
    ) -> Self {
        Self {
            source,
            transform,
            deadline,
            visited: RefCell::new(HashSet::from([root.clone()])),
        }
    }

    fn expired(&self) -> bool {
        self.deadline.is_some_and(|d| Instant::now() >= d)
    }
}

impl<S: AtspiSource> UiTree for AtspiTree<'_, S> {
    type Node = AtspiNode;

    fn props(&self, node: &AtspiNode) -> NodeProps {
        if self.expired() {
            return NodeProps::default();
        }
        let current = &node.siblings[node.index];
        let raw = self.source.raw_props(current);
        if matches!(
            raw.role,
            Role::DocumentWeb | Role::DocumentFrame | Role::HTMLContainer
        ) {
            self.source.poke(current);
        }
        NodeProps {
            control_type: uia_control_type(raw.role),
            name: raw.name,
            automation_id: raw.id,
            rect: raw.extents.and_then(|e| self.transform.convert(e)),
        }
    }

    fn first_child(&self, node: &AtspiNode) -> Option<AtspiNode> {
        if self.expired() {
            return None;
        }
        let mut visited = self.visited.borrow_mut();
        let kids: Vec<NodeRef> = self
            .source
            .children(&node.siblings[node.index])
            .into_iter()
            .filter(|k| visited.insert(k.clone()))
            .take(MAX_ELEMENTS)
            .collect();
        (!kids.is_empty()).then(|| AtspiNode {
            siblings: Rc::new(kids),
            index: 0,
        })
    }

    fn next_sibling(&self, node: &AtspiNode) -> Option<AtspiNode> {
        let next = node.index + 1;
        (next < node.siblings.len()).then(|| AtspiNode {
            siblings: Rc::clone(&node.siblings),
            index: next,
        })
    }
}

/// Walks one toplevel via `source`. Pokes first (for Chromium's lazy tree) and retries once after
/// `retry_wait` if the initial walk returns fewer than `MIN_ELEMENTS`.
pub(crate) fn walk_toplevel<S: AtspiSource>(
    source: &S,
    toplevel: &NodeRef,
    outer: (i32, i32),
    scale: f64,
    units: Units,
    caption: i32,
    limits: Limits,
    retry_wait: Duration,
) -> Vec<Found> {
    source.poke(toplevel);
    let found = walk_once(source, toplevel, outer, scale, units, caption, limits);
    if found.len() >= MIN_ELEMENTS || retry_wait.is_zero() {
        return found;
    }
    if limits
        .deadline
        .is_some_and(|d| Instant::now() + retry_wait >= d)
    {
        return found;
    }
    std::thread::sleep(retry_wait);
    source.poke(toplevel);
    walk_once(source, toplevel, outer, scale, units, caption, limits)
}

fn walk_once<S: AtspiSource>(
    source: &S,
    toplevel: &NodeRef,
    outer: (i32, i32),
    scale: f64,
    units: Units,
    caption: i32,
    limits: Limits,
) -> Vec<Found> {
    let top_extents = source.raw_props(toplevel).extents;
    let valid_scale = valid_scale(scale);
    let needs_children = top_extents.is_some_and(|(_, _, w, h)| {
        let s = choose_scale(outer, (w, h), valid_scale);
        (f64::from(w) * s).round() as i32 > outer.0 + 4
            || (f64::from(h) * s).round() as i32 > outer.1 + 4
    });
    let child_extents: Vec<_> = if needs_children {
        source
            .children(toplevel)
            .into_iter()
            .take(16)
            .filter_map(|k| source.raw_props(&k).extents)
            .collect()
    } else {
        Vec::new()
    };
    let transform =
        CoordTransform::from_window(outer, scale, units, caption, top_extents, &child_extents);
    let tree = AtspiTree::new(source, toplevel, transform, limits.deadline);
    let root = AtspiNode {
        siblings: Rc::new(vec![toplevel.clone()]),
        index: 0,
    };
    walk(&tree, &root, limits)
}

struct BusSource {
    conn: Connection,
    deadline: Instant,
}

impl BusSource {
    fn connect(deadline: Instant) -> Option<Self> {
        let session = Builder::session()
            .ok()?
            .method_timeout(CALL_TIMEOUT)
            .build()
            .ok()?;
        let bus = BusProxyBlocking::builder(&session)
            .cache_properties(CacheProperties::No)
            .build()
            .ok()?;
        let address: zbus::Address = bus.get_address().ok()?.parse().ok()?;
        let conn = Builder::address(address)
            .ok()?
            .method_timeout(CALL_TIMEOUT)
            .build()
            .ok()?;
        Some(Self { conn, deadline })
    }

    fn expired(&self) -> bool {
        Instant::now() >= self.deadline
    }

    fn accessible<'a>(&'a self, node: &'a NodeRef) -> Option<AccessibleProxyBlocking<'a>> {
        AccessibleProxyBlocking::builder(&self.conn)
            .destination(node.0.as_str())
            .ok()?
            .path(node.1.as_str())
            .ok()?
            .cache_properties(CacheProperties::No)
            .build()
            .ok()
    }

    fn component<'a>(&'a self, node: &'a NodeRef) -> Option<ComponentProxyBlocking<'a>> {
        ComponentProxyBlocking::builder(&self.conn)
            .destination(node.0.as_str())
            .ok()?
            .path(node.1.as_str())
            .ok()?
            .cache_properties(CacheProperties::No)
            .build()
            .ok()
    }

    fn pid_of(&self, bus_name: &str) -> Option<u32> {
        (!self.expired()).then_some(())?;
        let dbus = DBusProxy::new(&self.conn).ok()?;
        dbus.get_connection_unix_process_id(BusName::try_from(bus_name).ok()?)
            .ok()
    }

    fn is_visible(&self, node: &NodeRef) -> bool {
        self.accessible(node)
            .map(|p| {
                p.get_state()
                    .map(|s| s.contains(State::Showing) || s.contains(State::Visible))
                    .unwrap_or(true)
            })
            .unwrap_or(false)
    }
}

fn object_ref_to_node(r: ObjectRefOwned) -> Option<NodeRef> {
    if r.is_null() {
        return None;
    }
    let (name, path) = (r.name_as_str()?.to_owned(), r.path_as_str().to_owned());
    (!name.is_empty() && !path.is_empty()).then_some((name, path))
}

impl AtspiSource for BusSource {
    fn children(&self, node: &NodeRef) -> Vec<NodeRef> {
        if self.expired() {
            return Vec::new();
        }
        let Some(proxy) = self.accessible(node) else {
            return Vec::new();
        };
        proxy
            .get_children()
            .unwrap_or_default()
            .into_iter()
            .filter_map(object_ref_to_node)
            .collect()
    }

    fn raw_props(&self, node: &NodeRef) -> RawNode {
        let empty = || RawNode {
            role: Role::Unknown,
            name: String::new(),
            id: String::new(),
            extents: None,
        };
        let Some(proxy) = (!self.expired()).then(|| self.accessible(node)).flatten() else {
            return empty();
        };
        RawNode {
            role: proxy.get_role().unwrap_or(Role::Unknown),
            name: proxy.name().unwrap_or_default(),
            id: proxy.accessible_id().unwrap_or_default(),
            extents: self
                .component(node)
                .and_then(|c| c.get_extents(CoordType::Window).ok()),
        }
    }

    fn poke(&self, node: &NodeRef) {
        if !self.expired() {
            if let Some(proxy) = self.accessible(node) {
                let _ = proxy.get_attributes();
            }
        }
    }
}

fn parent_of(pid: u32) -> Option<u32> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    stat.rsplit_once(')')?
        .1
        .split_whitespace()
        .nth(1)?
        .parse()
        .ok()
}

fn read_window(win: &ActiveWindow, deadline: Instant) -> Option<Vec<Found>> {
    let source = BusSource::connect(deadline)?;
    let apps = source.children(&(REGISTRY_BUS.to_owned(), ROOT_PATH.to_owned()));
    let candidates: Vec<_> = apps
        .iter()
        .map(|a| AppCandidate {
            pid: source.pid_of(&a.0),
        })
        .collect();
    let (mut refs, mut toplevels) = (Vec::new(), Vec::new());
    for idx in pick_apps(win.pid, std::process::id(), &candidates, &parent_of) {
        if source.expired() {
            break;
        }
        source.poke(&apps[idx]);
        for kid in source.children(&apps[idx]) {
            if source.expired() {
                break;
            }
            let props = source.raw_props(&kid);
            toplevels.push(ToplevelCandidate {
                name: props.name,
                size: props.extents.map(|(_, _, w, h)| (w, h)),
                role: props.role,
                visible: source.is_visible(&kid),
            });
            refs.push(kid);
        }
    }
    let chosen = pick_toplevel(&win.title, win.size, win.scale, win.pid == 0, &toplevels)?;
    let limits = Limits {
        deadline: Some(deadline),
        ..Limits::default()
    };
    Some(walk_toplevel(
        &source,
        &refs[chosen],
        win.size,
        win.scale,
        win.units,
        win.caption,
        limits,
        RETRY_WAIT,
    ))
}

pub fn read_active() -> Option<RawScan> {
    let win = active_window()?;
    let outer = ScreenRect {
        left: 0,
        top: 0,
        right: win.size.0,
        bottom: win.size.1,
    };
    let clip = win.clip.map(|c| ScreenRect {
        left: c.x,
        top: c.y,
        right: c.x + c.width,
        bottom: c.y + c.height,
    });
    let frame = visible_frame(outer, clip);
    let (app, screen) = (win.app.clone(), screen_of(&win.title));
    let found = run_bounded(GIVE_UP, move || {
        read_window(&win, Instant::now() + WALK_TIME)
    })
    .flatten()
    .unwrap_or_default();
    let chrome = chrome_parts(None, &found, frame);
    Some(RawScan {
        app,
        screen,
        frame,
        found,
        chrome,
    })
}
