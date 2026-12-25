use super::files::UUID;
use crate::app_panel::imp_linux::launch_env;
use std::process::Command;

pub const ENABLED: &str = "enabled-extensions";
/// Wins over `enabled-extensions`; GNOME puts an extension here when the user turns it off.
pub const DISABLED: &str = "disabled-extensions";

/// The `org.gnome.shell` settings that decide which extensions run.
pub trait ShellSettings {
    fn list(&self, key: &str) -> Result<Vec<String>, String>;
    fn set_list(&self, key: &str, value: &[String]) -> Result<(), String>;
    /// `disable-user-extensions`: the user's switch for all extensions. Only read.
    fn extensions_off(&self) -> Result<bool, String>;
}

pub fn is_enabled(settings: &dyn ShellSettings) -> Result<bool, String> {
    let listed = |key| Ok::<_, String>(settings.list(key)?.iter().any(|id| id == UUID));
    Ok(listed(ENABLED)? && !listed(DISABLED)?)
}

/// Turns our extension on; every other entry stays, in its order.
pub fn enable(settings: &dyn ShellSettings) -> Result<(), String> {
    drop_uuid(settings, DISABLED)?;
    let mut enabled = settings.list(ENABLED)?;
    if enabled.iter().any(|id| id == UUID) {
        return Ok(());
    }
    enabled.push(UUID.to_owned());
    settings.set_list(ENABLED, &enabled)
}

/// Takes only our extension out of both lists.
pub fn forget(settings: &dyn ShellSettings) -> Result<(), String> {
    drop_uuid(settings, ENABLED)?;
    drop_uuid(settings, DISABLED)
}

fn drop_uuid(settings: &dyn ShellSettings, key: &str) -> Result<(), String> {
    let mut list = settings.list(key)?;
    let before = list.len();
    list.retain(|id| id != UUID);
    if list.len() == before {
        return Ok(());
    }
    settings.set_list(key, &list)
}

/// The user's real settings, through the `gsettings` program of the desktop. The library inside an
/// AppImage may lack the settings backend and would then lose the change without an error.
pub struct Gsettings;

impl Gsettings {
    fn run(&self, args: &[&str]) -> Result<String, String> {
        let mut command = Command::new("gsettings");
        command.args(args);
        launch_env::clean(&mut command);
        let output = command
            .output()
            .map_err(|e| format!("Could not run gsettings: {e}"))?;
        if !output.status.success() {
            let reason = String::from_utf8_lossy(&output.stderr);
            return Err(format!("gsettings failed: {}", reason.trim()));
        }
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
    }
}

impl ShellSettings for Gsettings {
    fn list(&self, key: &str) -> Result<Vec<String>, String> {
        let text = self.run(&["get", "org.gnome.shell", key])?;
        parse_list(&text).ok_or_else(|| format!("Could not read the GNOME setting {key}"))
    }

    fn set_list(&self, key: &str, value: &[String]) -> Result<(), String> {
        self.run(&["set", "org.gnome.shell", key, &print_list(value)])?;
        // A locked or unsaved setting is not always reported.
        if self.list(key)? == value {
            Ok(())
        } else {
            Err(format!("GNOME did not keep the change to {key}"))
        }
    }

    fn extensions_off(&self) -> Result<bool, String> {
        Ok(self.run(&["get", "org.gnome.shell", "disable-user-extensions"])? == "true")
    }
}

/// Reads a list of strings in GVariant text form: `['a', "it's"]`, `@as []`. None for anything it
/// does not fully understand, so a list is never written back with an entry missing.
pub fn parse_list(text: &str) -> Option<Vec<String>> {
    let text = text.trim();
    let text = text.strip_prefix("@as").unwrap_or(text).trim();
    let mut rest = text.strip_prefix('[')?.strip_suffix(']')?.trim_start();
    let mut list = Vec::new();
    while !rest.is_empty() {
        let quote = rest.chars().next().filter(|c| matches!(c, '\'' | '"'))?;
        let mut item = String::new();
        let mut chars = rest[1..].char_indices();
        let end = loop {
            match chars.next()? {
                (at, c) if c == quote => break at + 1,
                (_, '\\') => match chars.next()?.1 {
                    c @ ('\\' | '\'' | '"') => item.push(c),
                    _ => return None,
                },
                (_, c) => item.push(c),
            }
        };
        list.push(item);
        rest = rest[end + 1..].trim_start();
        if let Some(after) = rest.strip_prefix(',') {
            rest = after.trim_start();
            if rest.is_empty() {
                return None;
            }
        } else if !rest.is_empty() {
            return None;
        }
    }
    Some(list)
}

pub fn print_list(list: &[String]) -> String {
    if list.is_empty() {
        return "@as []".to_owned();
    }
    let quoted = |item: &String| format!("'{}'", item.replace('\\', "\\\\").replace('\'', "\\'"));
    let items: Vec<String> = list.iter().map(quoted).collect();
    format!("[{}]", items.join(", "))
}
