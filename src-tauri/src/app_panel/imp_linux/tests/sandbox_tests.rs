use super::super::browser::{owned_by, recognise};
use super::super::x11::sandbox::*;
use crate::app_panel_apps::desktop::DesktopEntry;

const INFO: &str =
    "[Application]\nname=com.brave.Browser\nruntime=runtime/org.example/x86_64/1\n\n\
    [Instance]\ninstance-id=1\nname=other\n";

#[test]
fn the_app_id_is_the_name_of_the_application_group() {
    assert_eq!(app_id(INFO).as_deref(), Some("com.brave.Browser"));
    let later = "[Instance]\nname=other\n[Application]\n name = org.example.App \n";
    assert_eq!(app_id(later).as_deref(), Some("org.example.App"));
    for none in [
        "",
        "name=org.example.App",
        "[Runtime]\nname=org.example.Platform\n",
        "[Application]\nname=\n",
        "[Application]\nruntime-name=x\n",
    ] {
        assert_eq!(app_id(none), None, "{none:?}");
    }
}

#[test]
fn the_app_id_has_the_form_the_browser_check_expects() {
    let entry = DesktopEntry {
        id: "com.brave.Browser.desktop".to_owned(),
        exec: "flatpak run com.brave.Browser".to_owned(),
        ..Default::default()
    };
    let browser = recognise(&entry).unwrap();
    assert_eq!(owned_by(&browser, app_id(INFO).as_deref(), ""), Some(true));
}

#[test]
fn only_a_plain_file_is_read() {
    let root = tempfile::tempdir().unwrap();
    let info = root.path().join(".flatpak-info");
    assert_eq!(flatpak_app(root.path()), None);
    std::fs::write(root.path().join("real"), INFO).unwrap();
    std::os::unix::fs::symlink("real", &info).unwrap();
    assert_eq!(flatpak_app(root.path()), None);
    std::fs::remove_file(&info).unwrap();
    std::fs::create_dir(&info).unwrap();
    assert_eq!(flatpak_app(root.path()), None);
    std::fs::remove_dir(&info).unwrap();
    std::fs::write(&info, INFO).unwrap();
    assert_eq!(
        flatpak_app(root.path()).as_deref(),
        Some("com.brave.Browser")
    );
}
