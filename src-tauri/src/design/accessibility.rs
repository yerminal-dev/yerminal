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
    use std::process::Command;
    use std::time::Duration;

    use atspi::proxy::bus::StatusProxyBlocking;
    use zbus::blocking::connection::Builder;
    use zbus::proxy::CacheProperties;

    use super::{enable_with, status_from, AccessibilityStatus};
    use crate::app_panel::clean_launch_env;

    const TIMEOUT: Duration = Duration::from_millis(500);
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

    fn run_gsettings(args: &[&str]) -> Result<String, String> {
        let mut cmd = Command::new("gsettings");
        cmd.args(args);
        clean_launch_env(&mut cmd);
        let output = cmd
            .output()
            .map_err(|e| format!("Could not run gsettings: {e}"))?;
        if !output.status.success() {
            let err = String::from_utf8_lossy(&output.stderr);
            return Err(format!("gsettings failed: {}", err.trim()));
        }
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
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
}
