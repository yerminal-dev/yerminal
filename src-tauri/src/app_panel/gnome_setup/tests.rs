use super::files::{swap_in_steps, ExtensionFiles, FilesState, FILES, METADATA, UUID};
use super::linux::{data_home, without_extension, Setup};
use super::settings::{ShellSettings, DISABLED, ENABLED};
use super::shell::{read_extension, LoadedExtension, Shell, ShellFacts, HOST_VERSION};
use super::SetupState;
use crate::app_panel::imp_linux::detect::SessionEnv;
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::PathBuf;
use tempfile::TempDir;
use zbus::zvariant::{OwnedValue, Value};

#[derive(Default)]
struct FakeSettings {
    lists: RefCell<HashMap<String, Vec<String>>>,
    off: Cell<bool>,
    locked: Cell<bool>,
    writes: Cell<u32>,
}

impl FakeSettings {
    fn get(&self, key: &str) -> Vec<String> {
        self.lists.borrow().get(key).cloned().unwrap_or_default()
    }

    fn put(&self, key: &str, value: &[&str]) {
        let value = value.iter().map(|v| v.to_string()).collect();
        self.lists.borrow_mut().insert(key.to_owned(), value);
    }
}

impl ShellSettings for FakeSettings {
    fn list(&self, key: &str) -> Result<Vec<String>, String> {
        Ok(self.get(key))
    }

    fn set_list(&self, key: &str, value: &[String]) -> Result<(), String> {
        if self.locked.get() {
            return Err("locked".to_owned());
        }
        self.writes.set(self.writes.get() + 1);
        self.lists
            .borrow_mut()
            .insert(key.to_owned(), value.to_vec());
        Ok(())
    }

    fn extensions_off(&self) -> Result<bool, String> {
        Ok(self.off.get())
    }
}

#[derive(Default)]
struct FakeShell(RefCell<ShellFacts>);

impl Shell for FakeShell {
    fn facts(&self) -> ShellFacts {
        self.0.borrow().clone()
    }
}

struct World {
    dir: TempDir,
    settings: FakeSettings,
    shell: FakeShell,
}

impl World {
    fn new() -> Self {
        World {
            dir: tempfile::tempdir().unwrap(),
            settings: FakeSettings::default(),
            shell: FakeShell::default(),
        }
    }

    fn setup(&self) -> Setup<'_> {
        Setup {
            files: ExtensionFiles::new(self.dir.path().join("share")),
            settings: &self.settings,
            shell: &self.shell,
        }
    }

    fn state(&self) -> SetupState {
        self.setup().status().state
    }

    fn target(&self) -> PathBuf {
        self.setup().files.target()
    }

    /// Everything below `gnome-shell`, to prove that nothing is left behind.
    fn shell_entries(&self) -> Vec<String> {
        let entries = fs::read_dir(self.dir.path().join("share/gnome-shell")).unwrap();
        entries
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect()
    }

    fn shell_says(&self, host_version: Option<u32>, extension: Option<LoadedExtension>) {
        *self.shell.0.borrow_mut() = ShellFacts {
            host_version,
            extension,
            shell_version: Some("50.1".to_owned()),
        };
    }
}

#[test]
fn the_embedded_metadata_names_the_folder_it_is_installed_to() {
    let metadata: serde_json::Value = serde_json::from_str(METADATA).unwrap();
    assert_eq!(metadata["uuid"], UUID);
    let names: Vec<&str> = FILES.iter().map(|(name, _)| *name).collect();
    assert!(names.contains(&"metadata.json") && names.contains(&"extension.js"));
}

#[test]
fn asking_for_the_status_changes_nothing() {
    let world = World::new();
    let status = world.setup().status();
    assert_eq!(status.state, SetupState::NotInstalled);
    assert!(!status.installed);
    assert!(!world.dir.path().join("share").exists());
    assert_eq!(world.settings.writes.get(), 0);
}

#[test]
fn install_writes_all_files_and_keeps_the_other_extensions_in_order() {
    let world = World::new();
    world.settings.put(ENABLED, &["b@x", "a@x"]);
    world.settings.put(DISABLED, &["c@x"]);
    let status = world.setup().install().unwrap();
    assert_eq!(status.state, SetupState::SignOutRequired);
    assert!(status.installed);
    for (name, content) in FILES {
        assert_eq!(
            &fs::read_to_string(world.target().join(name)).unwrap(),
            content
        );
    }
    assert_eq!(world.settings.get(ENABLED), ["b@x", "a@x", UUID]);
    assert_eq!(world.settings.get(DISABLED), ["c@x"]);
    assert_eq!(world.shell_entries(), ["extensions"]);
}

#[test]
fn installing_again_does_not_list_the_extension_twice() {
    let world = World::new();
    world.settings.put(ENABLED, &[UUID, "a@x"]);
    world.setup().install().unwrap();
    world.setup().install().unwrap();
    assert_eq!(world.settings.get(ENABLED), [UUID, "a@x"]);
    assert_eq!(world.settings.writes.get(), 0);
}

#[test]
fn allowing_again_after_the_user_turned_it_off_turns_it_on() {
    let world = World::new();
    world.setup().install().unwrap();
    world.settings.put(DISABLED, &["c@x", UUID]);
    assert_eq!(world.state(), SetupState::Disabled);
    world.setup().install().unwrap();
    assert_eq!(world.settings.get(DISABLED), ["c@x"]);
    assert_eq!(world.state(), SetupState::SignOutRequired);
}

#[test]
fn the_switch_for_all_extensions_is_reported_and_not_touched() {
    let world = World::new();
    world.settings.off.set(true);
    let status = world.setup().install().unwrap();
    assert_eq!(status.state, SetupState::ExtensionsOff);
    assert!(world.settings.off.get());
}

#[test]
fn remove_takes_only_our_entry_and_folder() {
    let world = World::new();
    world.settings.put(ENABLED, &["a@x"]);
    world.setup().install().unwrap();
    world.settings.put(ENABLED, &["a@x", UUID, "b@x"]);
    let other = world.target().with_file_name("a@x");
    fs::create_dir(&other).unwrap();
    let status = world.setup().remove().unwrap();
    assert_eq!(status.state, SetupState::NotInstalled);
    assert_eq!(world.settings.get(ENABLED), ["a@x", "b@x"]);
    assert!(other.is_dir());
    assert!(!world.target().exists());
    assert_eq!(world.shell_entries(), ["extensions"]);
    // Nothing left to remove is fine.
    world.setup().remove().unwrap();
}

#[test]
fn a_half_written_folder_is_noticed_and_the_next_install_repairs_it() {
    let world = World::new();
    world.settings.put(ENABLED, &[UUID]);
    fs::create_dir_all(world.target()).unwrap();
    fs::write(world.target().join("metadata.json"), METADATA).unwrap();
    assert_eq!(world.setup().files.state(), FilesState::Different);
    // The shell could not load it; the panel offers to install it again.
    let failed = LoadedExtension::Failed("no extension.js".to_owned());
    world.shell_says(None, Some(failed));
    assert_eq!(world.state(), SetupState::Error);
    world.shell_says(Some(HOST_VERSION), Some(LoadedExtension::Running));
    // What an interrupted attempt leaves beside it.
    let stage = world
        .dir
        .path()
        .join("share/gnome-shell/.yerminal-host.stage");
    fs::create_dir(&stage).unwrap();
    fs::write(stage.join("extension.js"), "half").unwrap();
    assert_eq!(world.setup().install().unwrap().state, SetupState::Active);
    assert_eq!(world.setup().files.state(), FilesState::Current);
    assert_eq!(world.shell_entries(), ["extensions"]);
}

#[test]
fn an_update_replaces_the_whole_folder() {
    let world = World::new();
    world.setup().install().unwrap();
    fs::write(world.target().join("extension.js"), "old").unwrap();
    fs::write(world.target().join("dropped.js"), "old").unwrap();
    // The old interface answers until the next session.
    world.shell_says(Some(HOST_VERSION - 1), Some(LoadedExtension::Running));
    assert_eq!(world.state(), SetupState::UpdateRequired);
    assert_eq!(
        world.setup().install().unwrap().state,
        SetupState::SignOutRequired
    );
    assert!(!world.target().join("dropped.js").exists());
    assert_eq!(world.shell_entries(), ["extensions"]);
}

#[test]
fn only_a_running_older_extension_asks_for_the_update() {
    let world = World::new();
    world.setup().install().unwrap();
    // yerminal was updated: the files are the ones of another version.
    fs::write(world.target().join("extension.js"), "old").unwrap();
    let running = Some(LoadedExtension::Running);
    for (version, extension, expected) in [
        // Installed in this session, so the shell has not loaded it yet.
        (None, None, SetupState::SignOutRequired),
        (
            None,
            Some(LoadedExtension::Other),
            SetupState::SignOutRequired,
        ),
        (
            Some(HOST_VERSION - 1),
            running.clone(),
            SetupState::UpdateRequired,
        ),
        (Some(HOST_VERSION), running.clone(), SetupState::Active),
        (Some(HOST_VERSION + 1), running.clone(), SetupState::Active),
        (None, running, SetupState::Error),
        (None, Some(LoadedExtension::OutOfDate), SetupState::Error),
    ] {
        world.shell_says(version, extension.clone());
        assert_eq!(world.state(), expected, "{version:?} {extension:?}");
    }
}

#[test]
fn the_swap_without_file_system_support_replaces_or_keeps_the_old_folder() {
    let dir = tempfile::tempdir().unwrap();
    let (new, target) = (dir.path().join(".x.stage"), dir.path().join("target"));
    fs::create_dir(&target).unwrap();
    fs::write(target.join("v"), "old").unwrap();
    assert!(swap_in_steps(&new, &target).is_err());
    assert_eq!(fs::read_to_string(target.join("v")).unwrap(), "old");
    fs::create_dir(&new).unwrap();
    fs::write(new.join("v"), "new").unwrap();
    swap_in_steps(&new, &target).unwrap();
    assert_eq!(fs::read_to_string(target.join("v")).unwrap(), "new");
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
}

#[test]
fn links_are_refused_and_what_they_point_to_stays() {
    for linked in ["gnome-shell", "gnome-shell/extensions", "target"] {
        let world = World::new();
        let elsewhere = world.dir.path().join("elsewhere");
        fs::create_dir(&elsewhere).unwrap();
        fs::write(elsewhere.join("extension.js"), "mine").unwrap();
        let link = match linked {
            "target" => world.target(),
            path => world.dir.path().join("share").join(path),
        };
        fs::create_dir_all(link.parent().unwrap()).unwrap();
        symlink(&elsewhere, &link).unwrap();

        assert_eq!(world.state(), SetupState::Error, "{linked}");
        assert!(world.setup().install().is_err(), "{linked}");
        assert!(world.setup().remove().is_err(), "{linked}");
        assert_eq!(world.settings.writes.get(), 0);
        assert_eq!(fs::read_dir(&elsewhere).unwrap().count(), 1);
        assert_eq!(
            fs::read_to_string(elsewhere.join("extension.js")).unwrap(),
            "mine"
        );
    }
}

#[test]
fn a_linked_file_or_stage_is_replaced_without_writing_through_it() {
    let world = World::new();
    world.setup().install().unwrap();
    let mine = world.dir.path().join("mine");
    fs::create_dir(&mine).unwrap();
    fs::write(mine.join("extension.js"), FILES[1].1).unwrap();
    let file = world.target().join("extension.js");
    fs::remove_file(&file).unwrap();
    symlink(mine.join("extension.js"), &file).unwrap();
    symlink(
        &mine,
        world
            .dir
            .path()
            .join("share/gnome-shell/.yerminal-host.stage"),
    )
    .unwrap();
    assert_eq!(world.setup().files.state(), FilesState::Different);
    world.setup().install().unwrap();
    assert!(!fs::symlink_metadata(&file).unwrap().is_symlink());
    assert_eq!(fs::read_dir(&mine).unwrap().count(), 1);
}

#[test]
fn a_setting_that_cannot_be_changed_is_an_error_and_not_a_success() {
    let world = World::new();
    world.settings.locked.set(true);
    assert_eq!(world.setup().install(), Err("locked".to_owned()));
    assert_eq!(world.state(), SetupState::Disabled);
}

#[test]
fn the_running_shell_decides_between_active_sign_out_and_error() {
    let world = World::new();
    world.setup().install().unwrap();
    let failed = LoadedExtension::Failed("boom".to_owned());
    for (version, extension, expected) in [
        (None, None, SetupState::SignOutRequired),
        (
            Some(HOST_VERSION),
            Some(LoadedExtension::Running),
            SetupState::Active,
        ),
        (
            Some(HOST_VERSION + 1),
            Some(LoadedExtension::Running),
            SetupState::SignOutRequired,
        ),
        (
            None,
            Some(LoadedExtension::Other),
            SetupState::SignOutRequired,
        ),
        (None, Some(LoadedExtension::Running), SetupState::Error),
        (None, Some(LoadedExtension::OutOfDate), SetupState::Error),
        (None, Some(failed), SetupState::Error),
    ] {
        world.shell_says(version, extension.clone());
        assert_eq!(world.state(), expected, "{version:?} {extension:?}");
    }
    assert!(world.setup().status().detail.unwrap().contains("boom"));
}

#[test]
fn nothing_is_installed_into_a_gnome_that_cannot_load_it() {
    let world = World::new();
    world.shell.0.borrow_mut().shell_version = Some("46.2".to_owned());
    assert_eq!(world.state(), SetupState::UnsupportedShell);
    assert!(world.setup().install().unwrap_err().contains("46.2"));
    assert!(!world.dir.path().join("share").exists());
}

#[test]
fn only_gnome_on_wayland_needs_the_extension_and_other_sessions_say_if_they_work() {
    let env = |session: &str, desktop: &str| SessionEnv {
        session_type: Some(session.to_owned()),
        wayland_display: (session == "wayland").then(|| "wayland-0".to_owned()),
        display: Some(":0".to_owned()),
        current_desktop: Some(desktop.to_owned()),
    };
    assert_eq!(without_extension(&env("wayland", "ubuntu:GNOME")), None);
    for desktop in ["ubuntu:GNOME", "KDE"] {
        let x11 = without_extension(&env("x11", desktop)).unwrap();
        assert_eq!(x11.state, SetupState::NotNeeded);
    }
    let kde = without_extension(&env("wayland", "KDE")).unwrap();
    assert_eq!(kde.state, SetupState::UnsupportedSession);
    assert!(kde.detail.unwrap().starts_with("KDE on Wayland"));
    let none = without_extension(&SessionEnv::default()).unwrap();
    assert_eq!(none.state, SetupState::UnsupportedSession);
}

#[test]
fn the_data_folder_follows_the_specification() {
    let path = |p: &str| Some(PathBuf::from(p));
    assert_eq!(data_home(path("/data"), path("/home/u")), path("/data"));
    assert_eq!(
        data_home(path("data"), path("/home/u")),
        path("/home/u/.local/share")
    );
    assert_eq!(data_home(None, None), None);
}

#[test]
fn the_shells_answer_about_the_extension_is_read() {
    let info = |state: f64, error: &str| {
        let value = |v: Value<'static>| OwnedValue::try_from(v).unwrap();
        HashMap::from([
            ("state".to_owned(), value(Value::from(state))),
            ("error".to_owned(), value(Value::from(error.to_owned()))),
        ])
    };
    assert_eq!(read_extension(&HashMap::new()), None);
    assert_eq!(
        read_extension(&info(1.0, "")),
        Some(LoadedExtension::Running)
    );
    assert_eq!(
        read_extension(&info(3.0, "boom")),
        Some(LoadedExtension::Failed("boom".to_owned()))
    );
    assert_eq!(
        read_extension(&info(4.0, "")),
        Some(LoadedExtension::OutOfDate)
    );
    assert_eq!(read_extension(&info(6.0, "")), Some(LoadedExtension::Other));
}

struct FakeHost;

#[zbus::interface(name = "io.github.yerminal_dev.Host1")]
impl FakeHost {
    #[zbus(property)]
    fn version(&self) -> u32 {
        super::shell::HOST_VERSION
    }
}

/// The commands against the real `gsettings` and a real session bus. It changes GNOME settings, so
/// it runs only in a throw-away home: `HOME`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME` and
/// `XDG_RUNTIME_DIR` below the folder named by `YERMINAL_ISOLATED_HOME`, inside `dbus-run-session`,
/// with the variables of a GNOME Wayland session.
#[test]
#[ignore = "needs an isolated session bus and home folder"]
fn the_commands_work_with_real_settings_in_an_isolated_session() {
    let isolated = PathBuf::from(std::env::var_os("YERMINAL_ISOLATED_HOME").unwrap());
    assert!(isolated.starts_with(std::env::temp_dir()));
    for name in [
        "HOME",
        "XDG_CONFIG_HOME",
        "XDG_DATA_HOME",
        "XDG_RUNTIME_DIR",
    ] {
        let path = PathBuf::from(std::env::var_os(name).unwrap());
        assert!(path.starts_with(&isolated), "{name} is not isolated");
    }
    let settings = super::settings::Gsettings;
    let others = ["b@x".to_owned(), "it's@x".to_owned()];
    settings.set_list(ENABLED, &others).unwrap();

    assert_eq!(super::linux::status().state, SetupState::NotInstalled);
    let installed = super::linux::install().unwrap();
    assert_eq!(installed.state, SetupState::SignOutRequired);
    assert_eq!(settings.list(ENABLED).unwrap(), ["b@x", "it's@x", UUID]);

    let host = zbus::blocking::connection::Builder::session()
        .and_then(|b| b.name("io.github.yerminal_dev.Host"))
        .and_then(|b| b.serve_at("/io/github/yerminal_dev/Host", FakeHost))
        .and_then(|b| b.build())
        .unwrap();
    assert_eq!(super::linux::status().state, SetupState::Active);
    drop(host);

    settings.set_list(DISABLED, &[UUID.to_owned()]).unwrap();
    assert_eq!(super::linux::status().state, SetupState::Disabled);
    assert_eq!(
        super::linux::remove().unwrap().state,
        SetupState::NotInstalled
    );
    assert_eq!(settings.list(ENABLED).unwrap(), others);
    assert!(settings.list(DISABLED).unwrap().is_empty());
}
