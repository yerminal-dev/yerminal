use super::super::browser::*;
use super::super::launch::AMBIGUOUS_WINDOW_MESSAGE;
use super::*;
use crate::app_panel_apps::desktop::{DesktopEntry, XdgEnv};
use std::cell::RefCell;
use std::os::unix::fs::PermissionsExt;
use std::sync::atomic::{AtomicU32, Ordering};

const SITE: &str = "https://music.example.org/";
const APP_CLASS: &str = "brave-music.example.org__-Default";
const WAIT: Duration = Duration::from_millis(450);

fn entry(id: &str, exec: &str) -> DesktopEntry {
    DesktopEntry {
        id: id.to_owned(),
        exec: exec.to_owned(),
        ..Default::default()
    }
}

fn brave() -> LinuxBrowser {
    recognise(&entry(
        "brave-browser.desktop",
        "/usr/bin/brave-browser-stable %U",
    ))
    .unwrap()
}

fn flatpak() -> LinuxBrowser {
    let exec = "/usr/bin/flatpak run --command=brave --file-forwarding com.brave.Browser @@u %U @@";
    recognise(&entry("com.brave.Browser.desktop", exec)).unwrap()
}

fn snap() -> LinuxBrowser {
    let exec = "env BAMF_DESKTOP_FILE_HINT=/x.desktop /snap/bin/chromium %U";
    recognise(&entry("chromium_chromium.desktop", exec)).unwrap()
}

#[test]
fn browsers_are_told_by_the_command_they_run() {
    let name = |id: &str, exec: &str| recognise(&entry(id, exec)).map(|b| b.product.name);
    assert_eq!(
        name("google-chrome.desktop", "/usr/bin/google-chrome-stable %U"),
        Some("Google Chrome")
    );
    assert_eq!(
        name("chromium-browser.desktop", "chromium-browser %U"),
        Some("Chromium")
    );
    assert_eq!(
        name(
            "microsoft-edge.desktop",
            "/usr/bin/microsoft-edge-stable %U"
        ),
        Some("Microsoft Edge")
    );
    assert_eq!(
        name("vivaldi-stable.desktop", "/usr/bin/vivaldi-stable %U"),
        Some("Vivaldi")
    );
    assert_eq!(
        name("brave-browser.desktop", "/home/user/bin/my-start %U"),
        Some("Brave")
    );
    assert_eq!(name("firefox.desktop", "firefox %u"), None);
    // An installed web app is no browser.
    assert_eq!(
        name(
            "brave-abc-Default.desktop",
            "/opt/brave.com/brave/brave --app-id=abc"
        ),
        None
    );
    assert_eq!(brave().package, Package::System);
    assert_eq!(
        flatpak().package,
        Package::Flatpak("com.brave.Browser".to_owned())
    );
    assert_eq!(snap().package, Package::Snap("chromium".to_owned()));
}

#[test]
fn the_command_is_the_users_own_plus_the_address() {
    let app = "--app=https://music.example.org/";
    assert_eq!(
        site_command(&brave(), SITE).unwrap(),
        ["/usr/bin/brave-browser-stable", app]
    );
    let words = site_command(&flatpak(), SITE).unwrap();
    assert_eq!(
        words[1..],
        [
            "run",
            "--command=brave",
            "--file-forwarding",
            "com.brave.Browser",
            app
        ]
    );
    let words = site_command(&snap(), SITE).unwrap();
    assert_eq!(words[2..], ["/snap/bin/chromium", app]);
}

#[test]
fn the_default_browser_wins_when_it_is_chromium_based() {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    let root = std::env::temp_dir().join(format!("yerminal-browser-{}-{n}", std::process::id()));
    let (apps, bin) = (root.join("applications"), root.join("bin"));
    std::fs::create_dir_all(&apps).unwrap();
    std::fs::create_dir_all(&bin).unwrap();
    let install = |name: &str| {
        let text = format!("[Desktop Entry]\nType=Application\nName={name}\nExec={name} %U\nMimeType=x-scheme-handler/https;\n");
        std::fs::write(apps.join(format!("{name}.desktop")), text).unwrap();
        std::fs::write(bin.join(name), "").unwrap();
        std::fs::set_permissions(bin.join(name), std::fs::Permissions::from_mode(0o755)).unwrap();
    };
    let default = |name: &str| {
        let text = format!("[Default Applications]\nx-scheme-handler/https={name}.desktop\n");
        std::fs::write(apps.join("mimeapps.list"), text).unwrap();
    };
    let env = XdgEnv {
        data_dirs: vec![root.clone()],
        path: vec![bin.clone()],
        ..Default::default()
    };
    let chosen = || choose(&env).map(|b| b.entry.id);
    install("firefox");
    default("firefox");
    assert_eq!(chosen(), None);
    install("vivaldi-stable");
    install("google-chrome");
    assert_eq!(chosen().as_deref(), Some("google-chrome.desktop"));
    default("vivaldi-stable");
    assert_eq!(chosen().as_deref(), Some("vivaldi-stable.desktop"));
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn a_class_has_to_carry_the_whole_address() {
    let product = brave().product;
    let of = |class: &str| class_match(class, product, SITE);
    assert_eq!(of(APP_CLASS), ClassMatch::Full);
    assert_eq!(of("brave-music.example.org__-Profile_1"), ClassMatch::Full);
    assert_eq!(of("music.example.org"), ClassMatch::Address);
    for other in [
        "",
        "brave-browser",
        "Brave-browser",
        "chrome-music.example.org__-Default",
        "brave-music.example.org__watch-Default",
        "brave-music.example.org.evil.test__-Default",
        "brave-example.org__-Default",
        "brave-music.example.org__-a-Default",
    ] {
        assert_eq!(of(other), ClassMatch::No, "{other}");
    }
    let page = "https://example.org/a/b?q=1#x";
    assert_eq!(
        class_match("brave-example.org__a_b-Default", product, page),
        ClassMatch::Full
    );
}

#[test]
fn the_process_behind_a_window_must_not_be_another_browser() {
    let (native, flatpak, snap) = (brave(), flatpak(), snap());
    let exe = "/opt/brave.com/brave/brave";
    assert_eq!(owned_by(&native, None, exe), Some(true));
    assert_eq!(
        owned_by(&native, None, "/opt/brave.com/brave/brave (deleted)"),
        Some(true)
    );
    assert_eq!(
        owned_by(&native, None, "/usr/lib/firefox/firefox"),
        Some(false)
    );
    assert_eq!(owned_by(&native, None, "/app/brave/brave"), Some(false));
    assert_eq!(
        owned_by(&native, Some("com.brave.Browser"), exe),
        Some(false)
    );
    assert_eq!(owned_by(&native, None, ""), None);
    assert_eq!(
        owned_by(&flatpak, Some("com.brave.Browser"), ""),
        Some(true)
    );
    assert_eq!(
        owned_by(&flatpak, Some("com.google.Chrome"), ""),
        Some(false)
    );
    assert_eq!(owned_by(&flatpak, None, exe), Some(false));
    assert_eq!(owned_by(&snap, Some("chromium_chromium"), ""), Some(true));
    assert_eq!(
        owned_by(
            &snap,
            None,
            "/snap/chromium/1/usr/lib/chromium-browser/chrome"
        ),
        Some(true)
    );
    // The address alone does not name the browser: without the process it is not enough.
    let mut window = window(1, rect(0, 0, 10, 10));
    window.class = "music.example.org".to_owned();
    let mut top = super::super::launch::as_top_window(&window);
    assert!(!is_site_window(&native, SITE, &top, None));
    top.exe = exe.to_owned();
    assert!(is_site_window(&native, SITE, &top, None));
}

fn classed(id: WindowId, class: &str) -> WindowInfo {
    WindowInfo {
        class: class.to_owned(),
        ..window(id, rect(0, 0, 400, 300))
    }
}

/// Opens the site on a desktop where the launch brings `new` windows; returns the command too.
fn open(before: Vec<WindowInfo>, new: Vec<WindowInfo>) -> (Result<WindowId, String>, Vec<String>) {
    let (host, _) = start(POLL);
    host.desk().windows.extend(before);
    let ran = RefCell::new(Vec::new());
    let result = obtain_with(&*host, &brave(), SITE, WAIT, &|argv| {
        ran.replace(argv.to_vec());
        host.desk().windows.extend(new.iter().cloned());
        Ok(4_000_000)
    });
    (result, ran.into_inner())
}

#[test]
fn the_new_window_of_the_site_is_taken() {
    let old = classed(200, APP_CLASS);
    let new = vec![classed(201, "brave-browser"), classed(202, APP_CLASS)];
    let (result, ran) = open(vec![old], new);
    assert_eq!(result, Ok(202));
    assert_eq!(
        ran,
        [
            "/usr/bin/brave-browser-stable",
            "--app=https://music.example.org/"
        ]
    );
}

#[test]
fn a_window_that_is_not_clearly_the_site_is_never_taken() {
    let old = || vec![classed(200, APP_CLASS)];
    let none = Err(NO_NEW_WINDOW_MESSAGE.to_owned());
    // The browser only raised the window the user already had, or opened a tab.
    assert_eq!(open(old(), vec![]).0, none);
    assert_eq!(open(vec![], vec![classed(201, "brave-browser")]).0, none);
    let mut foreign = classed(201, APP_CLASS);
    foreign.sandbox_id = Some("com.brave.Browser".to_owned());
    assert_eq!(open(vec![], vec![foreign]).0, none);
    let twins = vec![classed(201, APP_CLASS), classed(202, APP_CLASS)];
    assert_eq!(
        open(vec![], twins).0,
        Err(AMBIGUOUS_WINDOW_MESSAGE.to_owned())
    );
}

#[test]
fn nothing_starts_when_the_open_windows_are_unknown() {
    let (host, _) = start(POLL);
    host.desk().list_fails = true;
    let result = obtain_with(&*host, &brave(), SITE, WAIT, &|_| panic!("started"));
    assert!(result.is_err());
}

#[test]
fn a_browser_that_does_not_start_is_named() {
    let (host, _) = start(POLL);
    let result = obtain_with(&*host, &brave(), SITE, WAIT, &|_| Err("no".to_owned()));
    assert_eq!(result, Err("Brave: no".to_owned()));
}
