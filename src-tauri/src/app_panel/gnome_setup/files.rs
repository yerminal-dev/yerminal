use std::ffi::CString;
use std::fs;
use std::io::{ErrorKind, Write};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};

pub const UUID: &str = "yerminal-host@yerminal-dev.github.io";

pub const METADATA: &str = include_str!("../../../linux/gnome-extension/metadata.json");

/// Every file of the extension. A new file of `linux/gnome-extension` is added here and nowhere else.
pub const FILES: &[(&str, &str)] = &[
    ("metadata.json", METADATA),
    (
        "extension.js",
        include_str!("../../../linux/gnome-extension/extension.js"),
    ),
    (
        "hosted.js",
        include_str!("../../../linux/gnome-extension/hosted.js"),
    ),
];

/// Where a new version is prepared and an old one is taken apart. Beside `extensions`, not in it:
/// GNOME Shell must never find an unfinished folder there.
const STAGE: &str = ".yerminal-host.stage";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FilesState {
    Missing,
    /// Exactly the files of this yerminal.
    Current,
    /// Something else is in our folder: another version, or an incomplete one.
    Different,
    /// What is there is not ours to read or replace.
    Unusable(String),
}

/// The extension's folder of one user.
pub struct ExtensionFiles {
    data_home: PathBuf,
}

impl ExtensionFiles {
    pub fn new(data_home: PathBuf) -> Self {
        ExtensionFiles { data_home }
    }

    pub fn target(&self) -> PathBuf {
        self.shell_dir().join("extensions").join(UUID)
    }

    fn shell_dir(&self) -> PathBuf {
        self.data_home.join("gnome-shell")
    }

    fn stage(&self) -> PathBuf {
        self.shell_dir().join(STAGE)
    }

    pub fn state(&self) -> FilesState {
        let target = self.target();
        for dir in [
            &self.shell_dir(),
            &self.shell_dir().join("extensions"),
            &target,
        ] {
            match is_real_dir(dir) {
                Ok(true) => {}
                Ok(false) => return FilesState::Missing,
                Err(reason) => return FilesState::Unusable(reason),
            }
        }
        let same = |(name, content): &(&str, &str)| {
            let path = target.join(name);
            fs::symlink_metadata(&path).is_ok_and(|m| m.is_file())
                && fs::read(&path).is_ok_and(|bytes| bytes == content.as_bytes())
        };
        if FILES.iter().all(same) {
            FilesState::Current
        } else {
            FilesState::Different
        }
    }

    /// Puts the files of this yerminal in place in one step: at any moment the folder is absent,
    /// the old version or the complete new one.
    pub fn install(&self) -> Result<(), String> {
        fs::create_dir_all(&self.data_home).map_err(|e| failed("create", &self.data_home, &e))?;
        ensure_dir(&self.shell_dir())?;
        ensure_dir(&self.shell_dir().join("extensions"))?;
        let (stage, target) = (self.stage(), self.target());
        let replaces = is_real_dir(&target)?;
        discard(&stage)?;
        let placed = write_all(&stage).and_then(|()| {
            if replaces {
                swap(&stage, &target)
            } else {
                fs::rename(&stage, &target).map_err(|e| failed("create", &target, &e))
            }
        });
        // The stage now holds the old version, or what a failed attempt left.
        let cleaned = discard(&stage);
        placed.and(cleaned)
    }

    /// Deletes our folder only. Fine when it is not there.
    pub fn remove(&self) -> Result<(), String> {
        match self.state() {
            FilesState::Missing => return Ok(()),
            FilesState::Unusable(reason) => return Err(reason),
            FilesState::Current | FilesState::Different => {}
        }
        let (stage, target) = (self.stage(), self.target());
        discard(&stage)?;
        fs::rename(&target, &stage).map_err(|e| failed("remove", &target, &e))?;
        discard(&stage)
    }
}

/// Whether a folder is there. A link or a file in its place is an error: following it would change
/// files somewhere else.
fn is_real_dir(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_dir() => Ok(true),
        Ok(meta) if meta.is_symlink() => Err(format!(
            "{} is a symbolic link; yerminal does not follow it",
            path.display()
        )),
        Ok(_) => Err(format!("{} is not a folder", path.display())),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
        Err(e) => Err(failed("read", path, &e)),
    }
}

fn ensure_dir(path: &Path) -> Result<(), String> {
    if is_real_dir(path)? {
        return Ok(());
    }
    fs::create_dir(path).map_err(|e| failed("create", path, &e))
}

fn write_all(dir: &Path) -> Result<(), String> {
    fs::create_dir(dir).map_err(|e| failed("create", dir, &e))?;
    for (name, content) in FILES {
        let path = dir.join(name);
        fs::File::create_new(&path)
            .and_then(|mut file| {
                file.write_all(content.as_bytes())?;
                file.sync_all()
            })
            .map_err(|e| failed("write", &path, &e))?;
    }
    Ok(())
}

/// Exchanges two folders atomically; on a file system that cannot, moves them one after the other
/// and puts the old one back when the second move fails.
fn swap(new: &Path, target: &Path) -> Result<(), String> {
    let c_path = |path: &Path| CString::new(path.as_os_str().as_bytes()).map_err(|e| e.to_string());
    let (from, to) = (c_path(new)?, c_path(target)?);
    // SAFETY: both pointers are NUL-terminated strings that outlive the call.
    let result = unsafe {
        libc::renameat2(
            libc::AT_FDCWD,
            from.as_ptr(),
            libc::AT_FDCWD,
            to.as_ptr(),
            libc::RENAME_EXCHANGE,
        )
    };
    if result == 0 {
        return Ok(());
    }
    swap_in_steps(new, target)
}

pub(super) fn swap_in_steps(new: &Path, target: &Path) -> Result<(), String> {
    let old = new.with_extension("old");
    discard(&old)?;
    fs::rename(target, &old).map_err(|e| failed("replace", target, &e))?;
    if let Err(e) = fs::rename(new, target) {
        let _ = fs::rename(&old, target);
        return Err(failed("replace", target, &e));
    }
    discard(&old)
}

/// Deletes one of our work folders. A link is deleted itself, never what it points to.
fn discard(path: &Path) -> Result<(), String> {
    let result = match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_dir() => fs::remove_dir_all(path),
        Ok(_) => fs::remove_file(path),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    };
    result.map_err(|e| failed("remove", path, &e))
}

fn failed(what: &str, path: &Path, error: &std::io::Error) -> String {
    format!("Could not {what} {}: {error}", path.display())
}
