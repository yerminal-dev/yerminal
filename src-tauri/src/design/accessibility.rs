//! Linux desktop accessibility status for AT-SPI element reading.
//!
//! Accessibility is NEVER turned on silently: `design_accessibility_status` only reads the
//! setting, and `design_accessibility_enable` is called only from an explicit user click.

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccessibilityStatus {
    /// Whether desktop accessibility is currently enabled (always true where no toggle applies).
    pub enabled: bool,
    /// Whether this platform exposes a user-toggleable accessibility setting (Linux only).
    pub supported: bool,
}

/// Pure status decision from D-Bus `org.a11y.Status.IsEnabled` and GNOME `toolkit-accessibility`.
pub fn status_from(dbus: Option<bool>, gsettings: Option<bool>) -> AccessibilityStatus {
    AccessibilityStatus {
        enabled: dbus.or(gsettings).unwrap_or(false),
        supported: true,
    }
}

/// Pure enable logic: tries both D-Bus and GNOME gsettings so the change takes effect right away
/// and persists for newly started browsers; succeeds if at least one backend accepts the change.
pub fn enable_with(
    set_dbus: impl FnOnce() -> Result<(), String>,
    set_gsettings: impl FnOnce() -> Result<(), String>,
) -> Result<AccessibilityStatus, String> {
    let dbus = set_dbus();
    let gsettings = set_gsettings();
    if dbus.is_ok() || gsettings.is_ok() {
        return Ok(AccessibilityStatus {
            enabled: true,
            supported: true,
        });
    }
    Err(dbus.unwrap_err())
}

#[cfg(target_os = "linux")]
mod linux {
    use std::io::Read;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    use atspi::proxy::bus::StatusProxyBlocking;
    use zbus::blocking::connection::Builder;
    use zbus::proxy::CacheProperties;

    use super::{enable_with, status_from, AccessibilityStatus};
    use crate::app_panel::clean_launch_env;

    const TIMEOUT: Duration = Duration::from_millis(500);
    const GSETTINGS_TIMEOUT: Duration = Duration::from_secs(2);
    const SCHEMA: &str = "org.gnome.desktop.interface";
    const KEY: &str = "toolkit-accessibility";

    fn status_proxy() -> Result<(zbus::blocking::Connection, StatusProxyBlocking<'static>), String>
    {
        let conn = Builder::session()
            .and_then(|b| b.method_timeout(TIMEOUT).build())
            .map_err(|e| format!("Cannot connect to session bus: {e}"))?;
        let proxy = StatusProxyBlocking::builder(&conn)
            .cache_properties(CacheProperties::No)
            .build()
            .map_err(|e| format!("Cannot reach org.a11y.Status: {e}"))?;
        Ok((conn, proxy))
    }

    fn dbus_is_enabled() -> Option<bool> {
        let (_conn, proxy) = status_proxy().ok()?;
        proxy.is_enabled().ok()
    }

    fn set_dbus_enabled() -> Result<(), String> {
        let (_conn, proxy) = status_proxy()?;
        proxy
            .set_is_enabled(true)
            .map_err(|e| format!("Could not enable org.a11y.Status: {e}"))
    }

    /// Runs `cmd` with a hard wall-clock timeout, killing and reaping the child on expiry.
    pub(super) fn run_command_bounded(
        cmd: &mut Command,
        timeout: Duration,
    ) -> Result<String, String> {
        let mut child = cmd
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Could not run command: {e}"))?;
        let deadline = Instant::now() + timeout;
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) if Instant::now() >= deadline => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("gsettings timed out".to_owned());
                }
                Ok(None) => std::thread::sleep(Duration::from_millis(10)),
                Err(e) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!("Waiting for gsettings failed: {e}"));
                }
            }
        };
        let mut stdout = String::new();
        let mut stderr = String::new();
        if let Some(mut out) = child.stdout.take() {
            let _ = out.read_to_string(&mut stdout);
        }
        if let Some(mut err) = child.stderr.take() {
            let _ = err.read_to_string(&mut stderr);
        }
        if !status.success() {
            return Err(format!("gsettings failed: {}", stderr.trim()));
        }
        Ok(stdout.trim().to_owned())
    }

    fn run_gsettings(args: &[&str]) -> Result<String, String> {
        let mut cmd = Command::new("gsettings");
        cmd.args(args);
        clean_launch_env(&mut cmd);
        run_command_bounded(&mut cmd, GSETTINGS_TIMEOUT)
    }

    fn gsettings_is_enabled() -> Option<bool> {
        match run_gsettings(&["get", SCHEMA, KEY]).ok()?.as_str() {
            "true" => Some(true),
            "false" => Some(false),
            _ => None,
        }
    }

    fn set_gsettings_enabled() -> Result<(), String> {
        run_gsettings(&["set", SCHEMA, KEY, "true"]).map(|_| ())
    }

    pub fn status() -> AccessibilityStatus {
        status_from(dbus_is_enabled(), gsettings_is_enabled())
    }

    pub fn enable() -> Result<AccessibilityStatus, String> {
        enable_with(set_dbus_enabled, set_gsettings_enabled)
    }
}

/// Reports whether desktop accessibility is enabled. Read-only, never modifies settings.
#[tauri::command(async)]
pub fn design_accessibility_status() -> AccessibilityStatus {
    #[cfg(target_os = "linux")]
    return linux::status();
    #[cfg(not(target_os = "linux"))]
    AccessibilityStatus {
        enabled: true,
        supported: false,
    }
}

/// Enables desktop accessibility on Linux. Called ONLY from an explicit user click.
#[tauri::command(async)]
pub fn design_accessibility_enable() -> Result<AccessibilityStatus, String> {
    #[cfg(target_os = "linux")]
    return linux::enable();
    #[cfg(not(target_os = "linux"))]
    Ok(AccessibilityStatus {
        enabled: true,
        supported: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_prefers_dbus_and_falls_back_to_gsettings() {
        assert!(status_from(Some(true), Some(false)).enabled);
        assert!(!status_from(Some(false), Some(true)).enabled);
        assert!(status_from(None, Some(true)).enabled);
        assert!(!status_from(None, Some(false)).enabled);
        assert!(!status_from(None, None).enabled);
        assert!(status_from(None, None).supported);
    }

    #[test]
    fn enable_succeeds_if_either_backend_accepts() {
        assert!(
            enable_with(|| Ok(()), || Err("no gsettings".into()))
                .unwrap()
                .enabled
        );
        assert!(
            enable_with(|| Err("no dbus".into()), || Ok(()))
                .unwrap()
                .enabled
        );
        let err = enable_with(
            || Err("dbus failed".into()),
            || Err("gsettings failed".into()),
        );
        assert_eq!(err.unwrap_err(), "dbus failed");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn bounded_command_kills_hanging_child_on_timeout() {
        use std::process::Command;
        use std::time::{Duration, Instant};

        let started = Instant::now();
        let mut cmd = Command::new("sleep");
        cmd.arg("30");
        let err = linux::run_command_bounded(&mut cmd, Duration::from_millis(60)).unwrap_err();
        assert!(err.contains("timed out"), "{err}");
        assert!(started.elapsed() < Duration::from_secs(2));

        let mut ok_cmd = Command::new("printf");
        ok_cmd.arg("true\n");
        assert_eq!(
            linux::run_command_bounded(&mut ok_cmd, Duration::from_secs(1)).unwrap(),
            "true"
        );
    }
}
