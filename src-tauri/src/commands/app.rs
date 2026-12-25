/// Version of the engine that draws the app: WebView2 on Windows, WebKitGTK on Linux. `None` when
/// it cannot be read.
#[tauri::command(async)]
pub(crate) fn webview_version() -> Option<String> {
    tauri::webview_version().ok()
}

#[cfg(test)]
mod tests {
    #[cfg(target_os = "linux")]
    #[test]
    fn the_webview_version_is_a_dotted_number() {
        let version = super::webview_version().expect("webview version");
        assert!(version.split('.').count() >= 2, "{version}");
        assert!(version.split('.').all(|part| part.parse::<u32>().is_ok()), "{version}");
    }
}
