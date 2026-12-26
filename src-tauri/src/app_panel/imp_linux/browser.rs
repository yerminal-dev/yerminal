use super::launch::{launch_and_find, start, LAUNCH_WAIT};
use super::*;
use crate::app_panel_apps::desktop::{file_name, flatpak_run, program_index, DesktopEntry, XdgEnv};

const HTTPS: &str = "x-scheme-handler/https";

/// A Chromium based browser that knows `--app`.
#[derive(Debug, PartialEq, Eq)]
pub struct Product {
    pub name: &'static str,
    /// Command names and desktop file names, without a channel suffix.
    names: &'static [&'static str],
    flatpaks: &'static [&'static str],
    snaps: &'static [&'static str],
    /// What the class of an app window starts with.
    classes: &'static [&'static str],
    /// File names of the running program.
    programs: &'static [&'static str],
}

/// In the order they are tried when the default browser is none of them.
const PRODUCTS: [Product; 5] = [
    Product {
        name: "Brave",
        names: &["brave", "brave-browser", "com.brave.Browser"],
        flatpaks: &["com.brave.Browser"],
        snaps: &["brave"],
        classes: &["brave", "brave-browser"],
        programs: &["brave"],
    },
    Product {
        name: "Google Chrome",
        names: &["google-chrome", "com.google.Chrome"],
        flatpaks: &["com.google.Chrome", "com.google.ChromeDev"],
        snaps: &[],
        classes: &["chrome", "google-chrome"],
        programs: &["chrome"],
    },
    Product {
        name: "Chromium",
        names: &["chromium", "chromium-browser", "org.chromium.Chromium"],
        flatpaks: &[
            "org.chromium.Chromium",
            "io.github.ungoogled_software.ungoogled_chromium",
        ],
        snaps: &["chromium"],
        classes: &["chrome", "chromium", "chromium-browser"],
        programs: &["chrome", "chromium", "chromium-browser"],
    },
    Product {
        name: "Microsoft Edge",
        names: &["microsoft-edge", "com.microsoft.Edge"],
        flatpaks: &["com.microsoft.Edge", "com.microsoft.EdgeDev"],
        snaps: &[],
        classes: &["msedge", "microsoft-edge"],
        programs: &["msedge"],
    },
    Product {
        name: "Vivaldi",
        names: &["vivaldi", "com.vivaldi.Vivaldi"],
        flatpaks: &["com.vivaldi.Vivaldi"],
        snaps: &["vivaldi"],
        classes: &["vivaldi"],
        programs: &["vivaldi", "vivaldi-bin"],
    },
];

const CHANNELS: [&str; 7] = [
    "-stable",
    "-beta",
    "-nightly",
    "-unstable",
    "-dev",
    "-canary",
    "-snapshot",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Package {
    /// Installed on the system itself (deb, rpm, an unpacked folder).
    System,
    /// The app id.
    Flatpak(String),
    /// The snap name.
    Snap(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinuxBrowser {
    pub product: &'static Product,
    pub package: Package,
    pub entry: DesktopEntry,
}

/// Tells a Chromium based browser by the command its desktop entry runs. An installed web app runs the
/// browser too, but with `--app` or `--app-id`: that is no browser.
pub fn recognise(entry: &DesktopEntry) -> Option<LinuxBrowser> {
    let argv = entry.argv(None).ok()?;
    if argv.iter().any(|a| a.starts_with("--app")) {
        return None;
    }
    let product = |has: &dyn Fn(&Product) -> bool| PRODUCTS.iter().find(|p| has(p));
    let found = |product, package| LinuxBrowser {
        product,
        package,
        entry: entry.clone(),
    };
    if let Some(id) = flatpak_run(&argv) {
        let product = product(&|p| p.flatpaks.contains(&id))?;
        return Some(found(product, Package::Flatpak(id.to_owned())));
    }
    let program = argv.get(program_index(&argv))?;
    let name = file_name(program);
    if program.starts_with("/snap/bin/") || program.starts_with("/var/lib/snapd/snap/bin/") {
        // `/snap/bin/<snap>` or `/snap/bin/<snap>.<command>`.
        let snap = name.split('.').next().unwrap_or(name);
        let product = product(&|p| p.snaps.contains(&snap))?;
        return Some(found(product, Package::Snap(snap.to_owned())));
    }
    // The file name helps when the user's own copy of the entry runs a script.
    let by_name = |name: &str| product(&|p| p.names.contains(&without_channel(name)));
    let product = by_name(name).or_else(|| by_name(entry.id.strip_suffix(".desktop")?))?;
    Some(found(product, Package::System))
}

fn without_channel(name: &str) -> &str {
    let mut cut = CHANNELS.iter().filter_map(|c| name.strip_suffix(c));
    cut.next().unwrap_or(name)
}

/// The browser sites open in: the user's default one when it is Chromium based, otherwise the first
/// installed one that is. None when there is only another kind (Firefox) or no browser.
pub fn choose(env: &XdgEnv) -> Option<LinuxBrowser> {
    let installed = env.installed();
    if let Some(browser) = env.default_app(HTTPS, &installed).and_then(recognise) {
        return Some(browser);
    }
    let handles_sites = |e: &&DesktopEntry| e.mime_types.iter().any(|m| m == HTTPS);
    let mut found: Vec<LinuxBrowser> = installed
        .iter()
        .filter(handles_sites)
        .filter_map(recognise)
        .collect();
    // Stable: within a product the folder order of `installed` stays.
    found.sort_by_key(|b| PRODUCTS.iter().position(|p| p == b.product));
    found.into_iter().next()
}

/// The command that shows `url` as an app window: the user's own command line of the browser plus
/// `--app`, nothing else. No profile option, so the user's accounts are there.
pub fn site_command(browser: &LinuxBrowser, url: &str) -> Result<Vec<String>, String> {
    let args = app_launch_args(url);
    browser.entry.argv(args.first().map(String::as_str))
}

/// What Chromium names an app window after: host and path, with `_` for everything else.
/// `https://example.org/a/b` is `example.org__a_b`.
fn app_name(url: &str) -> Option<String> {
    let url = tauri::Url::parse(url).ok()?;
    Some(plain(&format!("{}_{}", url.host_str()?, url.path())))
}

/// Same form for both sides: Chromium replaces what a file name cannot hold.
fn plain(text: &str) -> String {
    let keep = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '-');
    let chars = text.chars().map(|c| if keep(c) { c } else { '_' });
    chars.collect::<String>().to_ascii_lowercase()
}

/// How well a window class names the address.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClassMatch {
    /// `<browser>-<address>-<profile>` of this browser (Wayland app id).
    Full,
    /// The address alone (the instance part of WM_CLASS on X11): the browser is not named.
    Address,
    No,
}

pub fn class_match(class: &str, product: &Product, url: &str) -> ClassMatch {
    let Some(address) = app_name(url) else {
        return ClassMatch::No;
    };
    let class = plain(class);
    let full = product.classes.iter().any(|prefix| {
        let rest = class.strip_prefix(prefix).and_then(|r| r.strip_prefix('-'));
        // Edge writes one more `_` before the address.
        let rest = rest.map(|r| r.strip_prefix('_').unwrap_or(r));
        let profile = rest
            .and_then(|r| r.strip_prefix(address.as_str()))
            .and_then(|r| r.strip_prefix('-'));
        profile.is_some_and(|p| !p.is_empty() && !p.contains('-'))
    });
    if full {
        ClassMatch::Full
    } else if class.trim_matches('_') == address.trim_matches('_') {
        ClassMatch::Address
    } else {
        ClassMatch::No
    }
}

/// Whether the process behind a window is this browser: the sandbox id the desktop reports, or the
/// program of the process (`exe`, empty when it cannot be read). None when neither is known.
pub fn owned_by(browser: &LinuxBrowser, sandbox: Option<&str>, exe: &str) -> Option<bool> {
    if let Some(id) = sandbox.filter(|id| !id.is_empty()) {
        return Some(match &browser.package {
            Package::System => false,
            Package::Flatpak(app) => id == app,
            // `chromium`, or `chromium_chromium` with the command.
            Package::Snap(snap) => id.split(['_', '.']).next() == Some(snap),
        });
    }
    if exe.is_empty() {
        return None;
    }
    // A replaced program file (the browser was updated while it ran) is marked by the kernel.
    let exe = exe.strip_suffix(" (deleted)").unwrap_or(exe);
    let place = match &browser.package {
        Package::System => !exe.starts_with("/app/") && !exe.starts_with("/snap/"),
        Package::Flatpak(_) => exe.starts_with("/app/"),
        Package::Snap(snap) => {
            exe.starts_with(&format!("/snap/{snap}/"))
                || exe.starts_with(&format!("/var/lib/snapd/snap/{snap}/"))
        }
    };
    Some(place && browser.product.programs.contains(&file_name(exe)))
}

/// The window of `url` in this browser. The class has to carry the address, and nothing known about
/// the process may contradict it; a class that does not name the browser needs the process.
pub fn is_site_window(
    browser: &LinuxBrowser,
    url: &str,
    window: &TopWindow,
    sandbox: Option<&str>,
) -> bool {
    let owned = owned_by(browser, sandbox, &window.exe);
    match class_match(&window.class, browser.product, url) {
        ClassMatch::Full => owned != Some(false),
        ClassMatch::Address => owned == Some(true),
        ClassMatch::No => false,
    }
}

/// Opens `url` in the user's browser and returns the window that came of it. A running browser
/// takes the request over from the started process, so the process id says nothing.
pub fn obtain_site(host: &dyn LinuxHost, url: &str) -> Result<WindowId, String> {
    let browser = choose(&XdgEnv::read()).ok_or(NO_BROWSER_MESSAGE)?;
    obtain_with(host, &browser, url, LAUNCH_WAIT, &|argv| start(argv, None))
}

pub fn obtain_with(
    host: &dyn LinuxHost,
    browser: &LinuxBrowser,
    url: &str,
    wait: std::time::Duration,
    start: &dyn Fn(&[String]) -> Result<u32, String>,
) -> Result<WindowId, String> {
    let argv = site_command(browser, url)?;
    launch_and_find(
        host,
        wait,
        NO_NEW_WINDOW_MESSAGE,
        || start(&argv).map_err(|e| format!("{}: {e}", browser.product.name)),
        |_, top, info| is_site_window(browser, url, top, info.sandbox_id.as_deref()),
    )
}
