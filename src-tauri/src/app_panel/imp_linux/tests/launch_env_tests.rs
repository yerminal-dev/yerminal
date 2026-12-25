use super::super::launch_env::{changes, runs_in};
use std::ffi::OsString;
use std::path::Path;

const IMAGE: &str = "/tmp/.mount_yermin1";

fn changed(vars: &[(&str, &str)]) -> Vec<(String, Option<String>)> {
    let text = |t: OsString| t.into_string().unwrap();
    let vars = vars.iter().map(|(n, v)| (n.into(), v.into()));
    changes(vars, Path::new(IMAGE))
        .into_iter()
        .map(|(name, value)| (text(name), value.map(text)))
        .collect()
}

fn one(name: &str, value: &str) -> Option<Option<String>> {
    changed(&[(name, value)]).pop().map(|(_, value)| value)
}

#[test]
fn entries_of_the_image_go_and_the_users_own_stay() {
    let lib = format!("{IMAGE}/usr/lib:{IMAGE}//usr/lib64:/opt/own/lib:");
    assert_eq!(
        one("LD_LIBRARY_PATH", &lib),
        Some(Some("/opt/own/lib".to_owned()))
    );
    let path = format!("/home/u/bin:{IMAGE}/usr/bin:/usr/bin");
    let kept = "/home/u/bin:/usr/bin".to_owned();
    assert_eq!(one("PATH", &path), Some(Some(kept)));
    assert_eq!(one("GTK_PATH", &format!("{IMAGE}/usr/lib/gtk")), Some(None));
}

#[test]
fn values_without_the_image_are_not_touched() {
    for (name, value) in [
        ("LD_LIBRARY_PATH", "/opt/own/lib::/opt/b"),
        ("PATH", "/usr/bin"),
        ("OTHER", "/tmp/.mount_yermin12/usr/lib"),
        ("EMPTY", ""),
        ("GDK_BACKEND", "x11"),
    ] {
        assert_eq!(one(name, value), None, "{name}");
    }
}

#[test]
fn what_the_runtime_says_about_the_image_goes() {
    let all = changed(&[
        ("APPDIR", IMAGE),
        ("APPIMAGE", "/home/u/yerminal.AppImage"),
        ("ARGV0", "yerminal"),
        ("OWD", "/home/u"),
        ("HOME", "/home/u"),
    ]);
    assert_eq!(all.len(), 4);
    assert!(all.iter().all(|(_, value)| value.is_none()));
}

#[test]
fn only_a_program_inside_the_image_runs_in_it() {
    let exe = Path::new("/tmp/.mount_yermin1/usr/bin/yerminal");
    assert!(runs_in(Path::new(IMAGE), exe));
    assert!(!runs_in(Path::new(IMAGE), Path::new("/usr/bin/yerminal")));
    assert!(!runs_in(Path::new("/"), exe));
    assert!(!runs_in(Path::new(""), exe));
}
