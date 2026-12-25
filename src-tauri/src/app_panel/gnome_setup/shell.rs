use super::files::UUID;
use std::collections::HashMap;
use std::time::Duration;
use zbus::blocking::{connection, Connection};
use zbus::zvariant::{OwnedValue, Value};

const HOST_NAME: &str = "io.github.yerminal_dev.Host";
const HOST_PATH: &str = "/io/github/yerminal_dev/Host";
const HOST_INTERFACE: &str = "io.github.yerminal_dev.Host1";
/// `VERSION` in the `extension.js` of this yerminal. It is raised with every change of the
/// extension: an older number means that the shell still runs the code from before an update.
pub const HOST_VERSION: u32 = 1;

/// What the running GNOME Shell says. Everything is empty when it cannot be asked.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ShellFacts {
    /// `Version` of our extension's service; None when it does not answer.
    pub host_version: Option<u32>,
    /// None: the shell has not loaded our extension in this session.
    pub extension: Option<LoadedExtension>,
    /// E.g. `50.1`.
    pub shell_version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LoadedExtension {
    Running,
    /// Its code failed (the reason of the shell).
    Failed(String),
    /// Not made for this version of the shell.
    OutOfDate,
    Other,
}

pub trait Shell {
    fn facts(&self) -> ShellFacts;
}

/// The shell of this session, on the session bus. Only reads.
pub struct SessionShell;

impl Shell for SessionShell {
    fn facts(&self) -> ShellFacts {
        let bus = connection::Builder::session()
            .and_then(|b| b.method_timeout(Duration::from_secs(2)).build());
        let Ok(bus) = bus else {
            return ShellFacts::default();
        };
        ShellFacts {
            host_version: property(&bus, HOST_NAME, HOST_PATH, HOST_INTERFACE, "Version")
                .and_then(|v| u32::try_from(v).ok()),
            extension: extension(&bus),
            shell_version: property(
                &bus,
                "org.gnome.Shell",
                "/org/gnome/Shell",
                "org.gnome.Shell.Extensions",
                "ShellVersion",
            )
            .and_then(|v| String::try_from(v).ok()),
        }
    }
}

fn property(
    bus: &Connection,
    name: &str,
    path: &str,
    interface: &str,
    property: &str,
) -> Option<OwnedValue> {
    let properties = Some("org.freedesktop.DBus.Properties");
    bus.call_method(Some(name), path, properties, "Get", &(interface, property))
        .ok()?
        .body()
        .deserialize()
        .ok()
}

fn extension(bus: &Connection) -> Option<LoadedExtension> {
    let reply = bus
        .call_method(
            Some("org.gnome.Shell"),
            "/org/gnome/Shell",
            Some("org.gnome.Shell.Extensions"),
            "GetExtensionInfo",
            &UUID,
        )
        .ok()?;
    let info: HashMap<String, OwnedValue> = reply.body().deserialize().ok()?;
    read_extension(&info)
}

/// The shell answers with an empty table for an extension it does not know.
pub fn read_extension(info: &HashMap<String, OwnedValue>) -> Option<LoadedExtension> {
    let Value::F64(state) = **info.get("state")? else {
        return None;
    };
    Some(match state as u32 {
        1 => LoadedExtension::Running,
        3 => LoadedExtension::Failed(match info.get("error").map(|v| &**v) {
            Some(Value::Str(reason)) => reason.to_string(),
            _ => String::new(),
        }),
        4 => LoadedExtension::OutOfDate,
        _ => LoadedExtension::Other,
    })
}
