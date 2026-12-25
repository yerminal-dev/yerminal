use super::super::desktop::*;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

/// A folder of its own with a `home` and a `system` data folder, a config folder and `bin`.
struct Desk(PathBuf);

impl Desk {
    fn new() -> Desk {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!("yerminal-xdg-{}-{n}", std::process::id()));
        let desk = Desk(root);
        for name in ["editor", "viewer"] {
            let program = desk.write(&format!("bin/{name}"), b"");
            std::fs::set_permissions(program, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        desk
    }

    fn write(&self, below: &str, bytes: &[u8]) -> PathBuf {
        let path = self.0.join(below);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, bytes).unwrap();
        path
    }

    /// An application file; returns its path as text.
    fn app(&self, below: &str, lines: &str) -> String {
        let text = format!("[Desktop Entry]\nType=Application\n{lines}\n");
        let path = self.write(below, text.as_bytes());
        path.to_str().unwrap().to_owned()
    }

    fn env(&self) -> XdgEnv {
        XdgEnv {
            data_dirs: vec![self.0.join("home"), self.0.join("system")],
            config_dirs: vec![self.0.join("config")],
            desktops: vec!["GNOME".to_owned()],
            path: vec![self.0.join("bin")],
        }
    }
}

impl Drop for Desk {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn entry(exec: &str) -> DesktopEntry {
    let text = format!("[Desktop Entry]\nType=Application\nName=My App\nIcon=my-icon\nExec={exec}");
    DesktopEntry::parse("app.desktop", Path::new("/apps/app.desktop"), &text).unwrap()
}

fn argv(exec: &str, target: Option<&str>) -> Vec<String> {
    entry(exec).argv(target).unwrap()
}

#[test]
fn only_the_main_group_of_an_application_is_read() {
    let text = "# comment\n[Desktop Entry]\nType=Application\nName = Editor\nName[de]=Bearbeiter\n\
        Exec=editor %U\nMimeType=text/plain;x-scheme-handler/https;\nTerminal=false\n\
        [Desktop Action new]\nName=New window\nExec=editor --new\n";
    let entry = DesktopEntry::parse("e.desktop", Path::new("/e.desktop"), text).unwrap();
    assert_eq!(
        (entry.name.as_str(), entry.exec.as_str()),
        ("Editor", "editor %U")
    );
    assert_eq!(entry.mime_types, ["text/plain", "x-scheme-handler/https"]);
    let link = "[Desktop Entry]\nType=Link\nURL=https://example.org";
    assert!(DesktopEntry::parse("l.desktop", Path::new("/l.desktop"), link).is_none());
}

#[test]
fn field_codes_are_replaced_and_the_target_goes_where_the_file_would() {
    assert_eq!(argv("app %U --last", Some("T")), ["app", "T", "--last"]);
    assert_eq!(argv("app %U", None), ["app"]);
    assert_eq!(argv("app --flag", Some("T")), ["app", "--flag", "T"]);
    assert_eq!(argv("app %f %u", Some("T")), ["app", "T"]);
    assert_eq!(
        argv("app %i %c 100%% %k", None),
        [
            "app",
            "--icon",
            "my-icon",
            "My App",
            "100%",
            "/apps/app.desktop"
        ]
    );
    assert_eq!(argv("app %m %d x", None), ["app", "x"]);
    assert!(entry("app %z").argv(None).is_err());
    assert!(entry("").argv(None).is_err());
}

#[test]
fn quoting_follows_the_specification_and_no_shell_syntax_is_special() {
    assert_eq!(
        argv(r#""/opt/my app/run" "a \"b\"""#, None),
        ["/opt/my app/run", r#"a "b""#]
    );
    // Two levels: the string escape, then the quoting rule.
    assert_eq!(
        argv(r#"app "\\$HOME" "a\\\\b""#, None),
        ["app", "$HOME", r"a\b"]
    );
    assert_eq!(
        argv("app $(id) ; `x` && y > z", None),
        ["app", "$(id)", ";", "`x`", "&&", "y", ">", "z"]
    );
    assert_eq!(argv(r#"app "" 'one two'"#, None), ["app", "", "one two"]);
    assert!(entry(r#"app "open"#).argv(None).is_err());
}

#[test]
fn flatpak_forwarding_marks_do_not_reach_the_app() {
    let exec = "/usr/bin/flatpak run --branch=stable --command=app --file-forwarding org.example.App @@u %U @@";
    let words = argv(exec, Some("--app=https://example.org"));
    assert_eq!(words[5..], ["org.example.App", "--app=https://example.org"]);
    assert_eq!(flatpak_run(&words), Some("org.example.App"));
    // Outside flatpak the word means nothing special.
    assert_eq!(argv("app @@ x", None), ["app", "@@", "x"]);
}

#[test]
fn folders_come_from_the_variables_with_the_documented_defaults() {
    let env = XdgEnv::from_vars(&|name| {
        let value = match name {
            "HOME" => "/home/user",
            "XDG_DATA_DIRS" => "relative:/usr/share/:/usr/share",
            "XDG_CURRENT_DESKTOP" => "ubuntu:GNOME",
            _ => return None,
        };
        Some(value.to_owned())
    });
    let data = [
        "/home/user/.local/share",
        "/home/user/.local/share/flatpak/exports/share",
        "/usr/share",
        "/var/lib/flatpak/exports/share",
        "/var/lib/snapd/desktop",
    ];
    assert_eq!(env.data_dirs, data.map(PathBuf::from));
    assert_eq!(
        env.config_dirs,
        ["/home/user/.config", "/etc/xdg"].map(PathBuf::from)
    );
    assert_eq!(env.desktops, ["ubuntu", "GNOME"]);
}

#[test]
fn the_first_folder_wins_and_missing_programs_are_left_out() {
    let desk = Desk::new();
    desk.app("home/applications/a.desktop", "Name=Mine\nExec=editor");
    desk.app("system/applications/a.desktop", "Name=Theirs\nExec=viewer");
    desk.app("home/applications/gone.desktop", "Hidden=true");
    desk.app("system/applications/gone.desktop", "Name=Gone\nExec=viewer");
    desk.app(
        "system/applications/missing.desktop",
        "Name=Missing\nExec=not-there",
    );
    desk.app(
        "system/applications/try.desktop",
        "Name=Try\nExec=viewer\nTryExec=not-there",
    );
    desk.app(
        "system/applications/kde/sub.desktop",
        "Name=Sub\nExec=viewer",
    );
    let found = desk.env().installed();
    let names: Vec<_> = found
        .iter()
        .map(|e| (e.id.as_str(), e.name.as_str()))
        .collect();
    assert_eq!(names, [("a.desktop", "Mine"), ("kde-sub.desktop", "Sub")]);
}

#[test]
fn the_default_app_follows_the_mimeapps_order() {
    let desk = Desk::new();
    let mime = "x-scheme-handler/https";
    for id in ["a", "b", "c"] {
        desk.app(
            &format!("system/applications/{id}.desktop"),
            "Name=X\nExec=viewer",
        );
    }
    let env = desk.env();
    let installed = env.installed();
    let default = || env.default_app(mime, &installed).map(|e| e.id.clone());
    assert_eq!(default(), None);
    desk.write(
        "system/applications/mimeapps.list",
        format!("[Default Applications]\n{mime}=c.desktop\n").as_bytes(),
    );
    assert_eq!(default().as_deref(), Some("c.desktop"));
    // An uninstalled default is skipped; an added association does not beat a default.
    desk.write("config/mimeapps.list", format!("[Added Associations]\n{mime}=a.desktop\n[Default Applications]\n{mime}=old.desktop;b.desktop;\n").as_bytes());
    assert_eq!(default().as_deref(), Some("b.desktop"));
    desk.write(
        "config/gnome-mimeapps.list",
        format!("[Default Applications]\n{mime}=a.desktop\n").as_bytes(),
    );
    assert_eq!(default().as_deref(), Some("a.desktop"));
}

#[test]
fn the_catalog_lists_menu_apps_by_name() {
    let desk = Desk::new();
    desk.app("system/applications/1.desktop", "Name=zeta\nExec=viewer");
    desk.app(
        "system/applications/2.desktop",
        "Name=Alpha\nExec=viewer\nOnlyShowIn=GNOME;",
    );
    desk.app(
        "system/applications/3.desktop",
        "Name=K\nExec=viewer\nOnlyShowIn=KDE;",
    );
    desk.app(
        "system/applications/4.desktop",
        "Name=N\nExec=viewer\nNotShowIn=GNOME;",
    );
    let helper = desk.app(
        "system/applications/5.desktop",
        "Name=H\nExec=viewer\nNoDisplay=true",
    );
    let shell = desk.app(
        "system/applications/6.desktop",
        "Name=T\nExec=viewer\nTerminal=true",
    );
    let env = desk.env();
    let names: Vec<_> = addable(&env).into_iter().map(|e| e.name).collect();
    assert_eq!(names, ["Alpha", "zeta"]);
    assert!(pick_app(&helper, &env).is_err());
    assert!(installed_app(&helper, &env).is_ok());
    assert!(installed_app(&shell, &env).is_err());
}

#[test]
fn only_installed_files_are_accepted_and_the_users_override_decides() {
    let desk = Desk::new();
    let system = desk.app("system/applications/a.desktop", "Name=Theirs\nExec=viewer");
    let download = desk.app("downloads/a.desktop", "Name=Bad\nExec=viewer");
    let env = desk.env();
    assert_eq!(pick_app(&system, &env).unwrap().name, "Theirs");
    assert!(pick_app(&download, &env).is_err());
    desk.app("home/applications/a.desktop", "Name=Mine\nExec=editor");
    assert_eq!(pick_app(&system, &env).unwrap().name, "Mine");
    desk.app("home/applications/a.desktop", "Hidden=true");
    assert!(installed_app(&system, &env).is_err());
}

#[test]
fn stored_paths_are_checked_by_their_form() {
    assert!(check_desktop_syntax("/usr/share/applications/a.desktop").is_ok());
    for bad in [
        "a.desktop",
        "/usr/../a.desktop",
        "/usr//a.desktop",
        "/usr/bin/a",
        "/usr/.desktop",
        "/a\n.desktop",
    ] {
        assert!(check_desktop_syntax(bad).is_err(), "{bad}");
    }
}

#[test]
fn icons_are_png_files_up_to_the_size_limit() {
    let png = |side: u32| {
        let mut bytes = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        bytes.extend(side.to_be_bytes());
        bytes.extend(side.to_be_bytes());
        bytes
    };
    let desk = Desk::new();
    let env = desk.env();
    let mut entry = entry("app");
    assert_eq!(env.icon_png(&entry, 256), None);
    desk.write("system/pixmaps/my-icon.png", &png(512));
    assert_eq!(env.icon_png(&entry, 256), None);
    desk.write("system/icons/hicolor/48x48/apps/my-icon.png", &png(48));
    assert_eq!(env.icon_png(&entry, 256), Some(png(48)));
    let fake = desk.write("fake.png", b"<svg/>");
    entry.icon = fake.to_str().unwrap().to_owned();
    assert_eq!(env.icon_png(&entry, 256), None);
    entry.icon = "../my-icon".to_owned();
    assert_eq!(env.icon_png(&entry, 256), None);
}
