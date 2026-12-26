//! A GNOME Shell of its own for `gnome_shell_tests`: no screen, its own buses, settings and home.
use super::*;
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use zbus::blocking::Connection;

const UUID: &str = "yerminal-host@yerminal-dev.github.io";
const DISPLAY: &str = "yerminal-test-0";
/// Tells a copy of the test program which part it plays.
pub const ROLE: &str = "YERMINAL_TEST_GNOME_ROLE";

const BUS: &str = r#"<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>unix:dir=DIR</listen><auth>EXTERNAL</auth>
<policy context="default"><allow send_destination="*" eavesdrop="true"/>
<allow eavesdrop="true"/><allow own="*"/></policy></busconfig>"#;

/// Killed when the test ends, however it ends.
pub struct Process(pub Child);

impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// The processes go before the folder they use.
pub struct GnomeDesktop {
    // Stopped first: it uses the buses.
    shell: Option<Process>,
    _buses: Vec<Process>,
    env: Vec<(&'static str, String)>,
    root: tempfile::TempDir,
}

impl GnomeDesktop {
    /// Signed in, with the extension in place.
    pub fn start() -> GnomeDesktop {
        let mut desktop = GnomeDesktop::new(&format!("enabled-extensions=['{UUID}']\n"));
        install(&desktop.root.path().join("data"));
        desktop.sign_in();
        desktop
    }

    /// Nobody is signed in and there is no extension. `keys`: more settings of the shell.
    pub fn new(keys: &str) -> GnomeDesktop {
        let root = tempfile::tempdir().unwrap();
        let dir = |name: &str| {
            let dir = root.path().join(name);
            fs::create_dir_all(&dir).unwrap();
            dir.to_str().unwrap().to_owned()
        };
        use std::os::unix::fs::PermissionsExt as _;
        fs::set_permissions(dir("run"), fs::Permissions::from_mode(0o700)).unwrap();
        let settings = PathBuf::from(dir("config/glib-2.0/settings"));
        let keys = format!(
            "[org/gnome/desktop/interface]\nenable-hot-corners=false\n[org/gnome/shell]\n\
             disable-user-extensions=false\nwelcome-dialog-last-shown-version='999'\n{keys}"
        );
        fs::write(settings.join("keyfile"), keys).unwrap();
        let conf = root.path().join("bus.conf");
        fs::write(&conf, BUS.replace("DIR", &dir("run"))).unwrap();

        let mut env = vec![
            ("PATH", "/usr/bin:/bin".to_owned()),
            ("LANG", "C.UTF-8".to_owned()),
            ("HOME", dir("home")),
            ("XDG_RUNTIME_DIR", dir("run")),
            ("XDG_CONFIG_HOME", dir("config")),
            ("XDG_DATA_HOME", dir("data")),
            ("XDG_CACHE_HOME", dir("cache")),
            ("XDG_CURRENT_DESKTOP", "GNOME".to_owned()),
            ("XDG_SESSION_TYPE", "wayland".to_owned()),
            ("GSETTINGS_BACKEND", "keyfile".to_owned()),
            ("GDK_BACKEND", "wayland".to_owned()),
            ("WAYLAND_DISPLAY", DISPLAY.to_owned()),
            ("NO_AT_BRIDGE", "1".to_owned()),
            ("LIBGL_ALWAYS_SOFTWARE", "1".to_owned()),
            ("LP_NUM_THREADS", "2".to_owned()),
        ];
        dir("data");
        let mut buses = Vec::new();
        for name in ["DBUS_SESSION_BUS_ADDRESS", "DBUS_SYSTEM_BUS_ADDRESS"] {
            let (bus, address) = start_bus(&conf, &env);
            buses.push(bus);
            env.push((name, address));
        }
        GnomeDesktop {
            shell: None,
            _buses: buses,
            env,
            root,
        }
    }

    /// Starts the shell; one that runs already is ended first.
    pub fn sign_in(&mut self) {
        drop(self.shell.take());
        // `Eval`, which the test looks through, is only there in unsafe mode.
        let shell = clean("gnome-shell", &self.env)
            .args(["--headless", "--unsafe-mode", "--no-x11"])
            .args(["--wayland-display", DISPLAY])
            .args(["--virtual-monitor", "1600x1000"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("gnome-shell");
        self.shell = Some(Process(shell));
    }

    /// Plays yerminal in `role` until that part ends; it must end well.
    pub fn play_yerminal(&self, test: &str, role: &str) {
        let mut yerminal = self.play(test, role, "yerminal");
        let end = Instant::now() + Duration::from_secs(100);
        let status = loop {
            match yerminal.0.try_wait().unwrap() {
                Some(status) => break status,
                None => assert!(Instant::now() < end, "timed out"),
            }
            std::thread::sleep(Duration::from_millis(100));
        };
        assert!(status.success(), "{role}");
    }

    /// Runs `test` of this program again as `role`, with `name` as its file name.
    pub fn play(&self, test: &str, role: &str, name: &str) -> Process {
        let program = self.root.path().join(role).join(name);
        fs::create_dir_all(program.parent().unwrap()).unwrap();
        fs::copy(std::env::current_exe().unwrap(), &program).unwrap();
        Process(replay(
            clean(program.to_str().unwrap(), &self.env),
            test,
            role,
        ))
    }
}

/// Only the variables of the private desktop: nothing leads to the user's own.
fn clean(program: &str, env: &[(&'static str, String)]) -> Command {
    let mut command = Command::new(program);
    command.env_clear().envs(env.iter().cloned());
    command
}

pub fn replay(mut command: Command, test: &str, role: &str) -> Child {
    command
        .args(["--exact", test, "--ignored", "--nocapture"])
        .env(ROLE, role)
        .spawn()
        .unwrap()
}

/// The extension as it is in the source tree.
fn install(data: &Path) {
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("linux/gnome-extension");
    let target = data.join("gnome-shell/extensions").join(UUID);
    fs::create_dir_all(&target).unwrap();
    for file in fs::read_dir(source).unwrap().flatten() {
        fs::copy(file.path(), target.join(file.file_name())).unwrap();
    }
    let metadata = target.join("metadata.json");
    if !metadata.exists() {
        let json = serde_json::json!({
            "uuid": UUID, "name": "yerminal", "description": "test", "shell-version": ["48", "49", "50"]
        });
        fs::write(metadata, json.to_string()).unwrap();
    }
}

fn start_bus(conf: &Path, env: &[(&'static str, String)]) -> (Process, String) {
    let mut bus = clean("dbus-daemon", env)
        .arg(format!("--config-file={}", conf.display()))
        .args(["--nofork", "--print-address=1"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("dbus-daemon");
    let mut address = String::new();
    BufReader::new(bus.stdout.take().unwrap())
        .read_line(&mut address)
        .unwrap();
    (Process(bus), address.trim().to_owned())
}

pub fn until<T>(what: &str, mut look: impl FnMut() -> Option<T>) -> T {
    let end = Instant::now() + Duration::from_secs(15);
    loop {
        if let Some(found) = look() {
            return found;
        }
        assert!(Instant::now() < end, "timed out: {what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// The shell seen from the inside.
pub struct Inside(Connection);

/// What the shell does with a window.
#[derive(Debug, Clone, PartialEq, serde::Deserialize)]
pub struct Look {
    pub frame: (i32, i32, i32, i32),
    pub clip: Option<(f64, f64, f64, f64)>,
    /// What the program draws outside its frame: left, top.
    pub margin: (i32, i32),
    pub opacity: u8,
    pub minimized: bool,
    pub maximized: bool,
}

impl Inside {
    pub fn new() -> Inside {
        let inside = Inside(Connection::session().unwrap());
        until("the shell", || {
            let starting = inside.eval("Main.layoutManager._startingUp");
            (starting? == "false").then_some(())
        });
        inside.eval("Main.overview.hide(); 0").unwrap();
        until("the desktop", || {
            (inside.eval("Main.overview.visible")? == "false").then_some(())
        });
        inside
    }

    pub fn eval(&self, script: &str) -> Option<String> {
        let shell = Some("org.gnome.Shell");
        let answer = self
            .0
            .call_method(shell, "/org/gnome/Shell", shell, "Eval", &script);
        let (done, value): (bool, String) = answer.ok()?.body().deserialize().ok()?;
        assert!(done, "{script}: {value}");
        Some(value)
    }

    pub fn on(&self, window: WindowId, script: &str) -> String {
        let find = "global.get_window_actors().map(a => a.meta_window)";
        self.eval(&format!(
            "{{ const w = {find}.find(w => w.get_id() === {window}); {script} }}"
        ))
        .unwrap()
    }

    pub fn look(&self, window: WindowId) -> Look {
        let json = self.on(
            window,
            "const a = w.get_compositor_private(), f = w.get_frame_rect(), b = w.get_buffer_rect();
             ({frame: [f.x, f.y, f.width, f.height], clip: a.has_clip ? a.get_clip() : null,
               margin: [f.x - b.x, f.y - b.y], opacity: a.opacity, minimized: w.minimized,
               maximized: w.maximized_horizontally})",
        );
        serde_json::from_str(&json).unwrap()
    }

    /// Titles of the windows that are not minimized, bottom first.
    pub fn stack(&self) -> Vec<String> {
        let json = self.eval(
            "global.display.sort_windows_by_stacking(global.get_window_actors()
               .map(a => a.meta_window)).filter(w => !w.minimized).map(w => w.get_title())",
        );
        serde_json::from_str(&json.unwrap()).unwrap()
    }

    pub fn extension(&self, on: bool) {
        let verb = if on { "enable" } else { "disable" };
        self.eval(&format!("Main.extensionManager.{verb}Extension('{UUID}')"))
            .unwrap();
    }
}
