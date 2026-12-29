use super::*;
use std::collections::HashSet;

/// Larger files are not desktop entries.
const MAX_ENTRY_BYTES: u64 = 1024 * 1024;
/// Folders below `applications` that are searched.
const MAX_DEPTH: usize = 4;

/// Where the desktop keeps its applications (XDG Base Directory Specification).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct XdgEnv {
    /// Data folders, most important first: XDG_DATA_HOME, the user's Flatpak exports, XDG_DATA_DIRS,
    /// then the system Flatpak and Snap exports (a session does not always list those).
    pub data_dirs: Vec<PathBuf>,
    /// XDG_CONFIG_HOME, then XDG_CONFIG_DIRS.
    pub config_dirs: Vec<PathBuf>,
    /// XDG_CURRENT_DESKTOP, split.
    pub desktops: Vec<String>,
    /// PATH, split.
    pub path: Vec<PathBuf>,
}

impl XdgEnv {
    pub fn read() -> Self {
        Self::from_vars(&|name| std::env::var(name).ok())
    }

    pub fn from_vars(var: &dyn Fn(&str) -> Option<String>) -> Self {
        let set = |name| var(name).filter(|v| !v.trim().is_empty());
        // The specification says to ignore relative paths.
        let dirs = |text: &str| -> Vec<PathBuf> {
            let all = text.split(':').map(PathBuf::from);
            all.filter(|p| p.is_absolute()).collect()
        };
        let home = dirs(&set("HOME").unwrap_or_default());
        let base = |name, below: &str| -> Vec<PathBuf> {
            let own = dirs(&set(name).unwrap_or_default());
            if own.is_empty() {
                home.iter().map(|h| h.join(below)).collect()
            } else {
                own.into_iter().take(1).collect()
            }
        };
        let listed = |name, default: &str| dirs(&set(name).unwrap_or_else(|| default.to_owned()));

        let mut data_dirs = base("XDG_DATA_HOME", ".local/share");
        let user_flatpak = data_dirs.first().map(|d| d.join("flatpak/exports/share"));
        data_dirs.extend(user_flatpak);
        data_dirs.extend(listed("XDG_DATA_DIRS", "/usr/local/share:/usr/share"));
        data_dirs.extend(dirs(
            "/var/lib/flatpak/exports/share:/var/lib/snapd/desktop",
        ));
        let mut seen = HashSet::new();
        // PathBuf compares by components: `/usr/share/` is `/usr/share`.
        data_dirs.retain(|d| seen.insert(d.clone()));

        let mut config_dirs = base("XDG_CONFIG_HOME", ".config");
        config_dirs.extend(listed("XDG_CONFIG_DIRS", "/etc/xdg"));
        let desktops = set("XDG_CURRENT_DESKTOP").unwrap_or_default();
        XdgEnv {
            data_dirs,
            config_dirs,
            desktops: desktops
                .split(':')
                .map(str::trim)
                .filter(|d| !d.is_empty())
                .map(str::to_owned)
                .collect(),
            path: dirs(&set("PATH").unwrap_or_default()),
        }
    }

    fn application_dirs(&self) -> impl Iterator<Item = PathBuf> + '_ {
        self.data_dirs.iter().map(|d| d.join("applications"))
    }

    /// The desktop file id of a path below one of the `applications` folders.
    pub fn id_of(&self, path: &Path) -> Option<String> {
        self.application_dirs().find_map(|dir| id_below(&dir, path))
    }

    /// Every installed application, in folder order and by id within a folder. The first file of an
    /// id decides: a `Hidden` one removes the application. Programs that are not there are left out.
    pub fn installed(&self) -> Vec<DesktopEntry> {
        let mut seen = HashSet::new();
        let mut found = Vec::new();
        for dir in self.application_dirs() {
            let mut files = Vec::new();
            collect(&dir, MAX_DEPTH, &mut files);
            files.sort();
            for path in files {
                let Some(id) = id_below(&dir, &path) else {
                    continue;
                };
                if !seen.insert(id.clone()) {
                    continue;
                }
                let entry = read_text(&path).and_then(|t| DesktopEntry::parse(&id, &path, &t));
                found.extend(entry.filter(|e| !e.hidden && self.runnable(e)));
            }
        }
        found
    }

    /// `TryExec` and the program of `Exec` are both there.
    fn runnable(&self, entry: &DesktopEntry) -> bool {
        let Ok(argv) = entry.argv(None) else {
            return false;
        };
        let program = argv.get(program_index(&argv));
        (entry.try_exec.is_empty() || self.has_program(&entry.try_exec))
            && program.is_some_and(|p| self.has_program(p))
    }

    fn has_program(&self, program: &str) -> bool {
        self.program_path(program).is_some()
    }

    /// The executable file a command name stands for: the path itself, or the first one in PATH.
    pub fn program_path(&self, program: &str) -> Option<PathBuf> {
        if program.contains('/') {
            let path = PathBuf::from(program);
            return (path.is_absolute() && is_executable(&path)).then_some(path);
        }
        let mut paths = self.path.iter().map(|d| d.join(program));
        paths.find(|p| is_executable(p))
    }

    /// Meant for the application menu of this desktop.
    pub fn shown(&self, entry: &DesktopEntry) -> bool {
        let here = |names: &[String]| names.iter().any(|n| self.desktops.contains(n));
        !entry.no_display
            && (entry.only_show_in.is_empty() || here(&entry.only_show_in))
            && !here(&entry.not_show_in)
    }

    /// The application that opens `mime`, by the `mimeapps.list` rules: the first installed one of
    /// `[Default Applications]`, then of the added associations.
    pub fn default_app<'a>(
        &self,
        mime: &str,
        installed: &'a [DesktopEntry],
    ) -> Option<&'a DesktopEntry> {
        let find = |id: &String| installed.iter().find(|e| e.id == *id);
        let lists: Vec<String> = self
            .mimeapps_files()
            .iter()
            .filter_map(|p| read_text(p))
            .collect();
        let default = lists
            .iter()
            .flat_map(|text| associations(text, "[Default Applications]", mime))
            .find_map(|id| find(&id));
        if default.is_some() {
            return default;
        }
        let mut removed = Vec::new();
        for text in &lists {
            let added = associations(text, "[Added Associations]", mime);
            let kept = added.iter().filter(|id| !removed.contains(*id));
            if let Some(entry) = kept.clone().find_map(find) {
                return Some(entry);
            }
            removed.extend(associations(text, "[Removed Associations]", mime));
        }
        None
    }

    /// Lookup order of the MIME Applications Associations Specification: configuration before data
    /// folders, and in each folder the file of the current desktop first.
    fn mimeapps_files(&self) -> Vec<PathBuf> {
        let names: Vec<String> = self
            .desktops
            .iter()
            .map(|d| format!("{}-mimeapps.list", d.to_lowercase()))
            .chain(["mimeapps.list".to_owned()])
            .collect();
        self.config_dirs
            .iter()
            .cloned()
            .chain(self.application_dirs())
            .flat_map(|dir| names.iter().map(move |n| dir.join(n)).collect::<Vec<_>>())
            .collect()
    }
}

fn associations(text: &str, group: &str, mime: &str) -> Vec<String> {
    let mut inside = false;
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') {
            inside = line == group;
        } else if inside {
            if let Some((_, ids)) = line.split_once('=').filter(|(k, _)| k.trim() == mime) {
                let ids = ids.split(';').map(str::trim);
                return ids.filter(|i| !i.is_empty()).map(str::to_owned).collect();
            }
        }
    }
    Vec::new()
}

fn id_below(dir: &Path, path: &Path) -> Option<String> {
    let below = path.strip_prefix(dir).ok()?.to_str()?;
    below.ends_with(".desktop").then(|| below.replace('/', "-"))
}

fn collect(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    for item in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = item.path();
        // Follows links: Flatpak exports are links into the app.
        if path.is_dir() {
            if depth > 1 {
                collect(&path, depth - 1, out);
            }
        } else if path.extension().is_some_and(|e| e == "desktop") {
            out.push(path);
        }
    }
}

fn read_text(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_ENTRY_BYTES {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}
