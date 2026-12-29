use super::actions::{apply, plan, replace, Action};
use super::read::{parse, read_tool, Broken, Found, MAX_BYTES};
use super::{commands, jsonc, listing, Env, State, Tool, SERVERS};
use std::path::PathBuf;
use std::time::{Duration, Instant};

mod actions;
mod reading;

/// A temporary HOME with fake programs on its own PATH.
struct Home {
    dir: tempfile::TempDir,
}

impl Home {
    fn new() -> Home {
        let home = Home {
            dir: tempfile::tempdir().unwrap(),
        };
        std::fs::create_dir(home.path("bin")).unwrap();
        home
    }

    fn path(&self, relative: &str) -> PathBuf {
        self.dir.path().join(relative)
    }

    fn write(&self, relative: &str, text: impl AsRef<[u8]>) -> PathBuf {
        let path = self.path(relative);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, text).unwrap();
        path
    }

    fn read(&self, relative: &str) -> String {
        std::fs::read_to_string(self.path(relative)).unwrap()
    }

    #[cfg(unix)]
    fn program(&self, name: &str, script: &str) {
        use std::os::unix::fs::PermissionsExt;
        let path = self.write(
            &format!("bin/{name}"),
            format!("#!/bin/sh\nPATH=/usr/bin:/bin\n{script}\n"),
        );
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    fn env(&self) -> Env {
        Env {
            home: self.dir.path().to_path_buf(),
            path: self.path("bin").into_os_string(),
            claude_dir: None,
            codex_home: None,
            xdg_config: None,
            kimi_home: None,
            limit: Duration::from_secs(10),
        }
    }
}

fn index(name: &str) -> usize {
    SERVERS
        .iter()
        .position(|server| server.name == name)
        .unwrap()
}

fn only(names: &[&str]) -> Found {
    let mut found = Found::default();
    names.iter().for_each(|name| found[index(name)] = true);
    found
}
