use super::super::agy_limits::{capture, CAPTURE_FLAG, LIMITS_FILE};
use super::super::agy_status_line::{
    apply, capture_command, is_on, is_own_entry, settings_path, settings_path_str, RECORD_FILE,
};
use super::super::status_line::StatusLineState;
use super::*;

const FILLED: &str = "{\n  \"colorScheme\": \"dark\",\n  \"usageIndicators\": [\"context\"],\n  \"verbosity\": \"medium\"\n}\n";
const OWN: &str = r#"{"statusLine":{"type":"command","command":"~/.gemini/antigravity-cli/statusline.sh"}}"#;

struct Setup {
    dir: tempfile::TempDir,
    exe: PathBuf,
}

impl Setup {
    fn new() -> Self {
        let exe = PathBuf::from(if cfg!(windows) { r"C:\Apps\yerminal.exe" } else { "/opt/yerminal" });
        Self { dir: tempfile::tempdir().unwrap(), exe }
    }

    fn with(text: &str) -> Self {
        let setup = Self::new();
        setup.write(text);
        setup
    }

    fn data(&self) -> PathBuf {
        self.dir.path().join("data").join("agent-usage")
    }

    fn file(&self) -> PathBuf {
        settings_path(&self.dir.path().join("home"))
    }

    fn write(&self, text: &str) {
        fs::create_dir_all(self.file().parent().unwrap()).unwrap();
        fs::write(self.file(), text).unwrap();
    }

    fn text(&self) -> String {
        fs::read_to_string(self.file()).unwrap()
    }

    fn command(&self) -> String {
        let text = self.text();
        let settings: serde_json::Value = serde_json::from_str(text.strip_prefix('\u{feff}').unwrap_or(&text)).unwrap();
        assert_eq!(settings["statusLine"]["stack_with_default"], true);
        settings["statusLine"]["command"].as_str().unwrap().to_owned()
    }

    fn apply(&self, on: bool) -> Result<StatusLineState, String> {
        apply(&self.data(), &self.file(), &self.exe, on)
    }

    fn agy_files(&self) -> Vec<String> {
        let entries = fs::read_dir(self.file().parent().unwrap()).unwrap();
        entries.map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect()
    }
}

#[test]
fn without_permission_no_agy_file_is_changed_or_made() {
    let setup = Setup::new();
    assert_eq!(setup.apply(false), Ok(StatusLineState::Off));
    assert_eq!(fs::read_dir(setup.dir.path()).unwrap().count(), 0);

    let like_ours = r#"{"statusLine":{"command":"y --agy-usage-capture d","stack_with_default":true}}"#;
    for text in [FILLED, OWN, like_ours, "{ broken", ""] {
        let setup = Setup::with(text);
        let modified = fs::metadata(setup.file()).unwrap().modified().unwrap();
        assert_eq!(setup.apply(false), Ok(StatusLineState::Off));
        assert_eq!(setup.text(), text);
        assert_eq!(fs::metadata(setup.file()).unwrap().modified().unwrap(), modified);
        assert!(!setup.data().exists() && !is_on(&setup.data()));
    }
}

#[test]
fn agy_status_line_is_added_and_removed_preserving_rest_and_handling_normalization() {
    let crlf = FILLED.replace('\n', "\r\n");
    let bom = format!("\u{feff}{FILLED}");
    for text in [FILLED, &crlf, &bom, r#"{"b":1,"a":2}"#, "{}"] {
        let setup = Setup::with(text);
        assert_eq!(setup.apply(true), Ok(StatusLineState::Active));
        let added = setup.text();
        assert!(added.starts_with(text.trim_end().trim_end_matches('}').trim_end()), "{added}");
        assert_eq!(added.contains("\r\n"), text.contains("\r\n"));
        assert!(setup.command().contains(CAPTURE_FLAG));
        assert!(is_on(&setup.data()));

        // Re-applying changes nothing.
        assert_eq!(setup.apply(true), Ok(StatusLineState::Active));
        assert_eq!(setup.text(), added);

        assert_eq!(setup.apply(false), Ok(StatusLineState::Off));
        assert_eq!(setup.text(), text);
        assert_eq!(setup.agy_files(), ["settings.json"]);
        assert_eq!(fs::read_dir(setup.data()).unwrap().count(), 0);
    }

    // Antigravity CLI normalizes settings.json on startup by dropping default keys like "type": "command".
    let setup = Setup::with(FILLED);
    setup.apply(true).unwrap();
    let cmd = setup.command();
    let normalized = serde_json::json!({
        "colorScheme": "dark",
        "statusLine": { "command": cmd, "stack_with_default": true }
    });
    setup.write(&serde_json::to_string_pretty(&normalized).unwrap());
    assert!(is_own_entry(&normalized["statusLine"], &cmd));
    assert_eq!(setup.apply(true), Ok(StatusLineState::Active));
    assert_eq!(setup.apply(false), Ok(StatusLineState::Off));
    let after: serde_json::Value = serde_json::from_str(&setup.text()).unwrap();
    assert!(after.get("statusLine").is_none());
    assert_eq!(after["colorScheme"], "dark");
}

#[test]
fn missing_agy_settings_file_is_created_and_cleaned_up() {
    let setup = Setup::new();
    assert_eq!(setup.apply(true), Ok(StatusLineState::Active));
    assert!(setup.command().contains(CAPTURE_FLAG));
    assert_eq!(setup.agy_files(), ["settings.json"]);
    assert_eq!(setup.apply(false), Ok(StatusLineState::Off));
    assert_eq!(setup.text(), "{}\n");
}

#[test]
fn user_status_line_or_boolean_is_never_replaced_or_removed() {
    for existing in [OWN, r#"{"statusLine":false}"#, r#"{"statusLine":true}"#] {
        let setup = Setup::with(existing);
        assert_eq!(setup.apply(true), Ok(StatusLineState::Own));
        assert!(!is_on(&setup.data()));
        assert_eq!(setup.apply(false), Ok(StatusLineState::Off));
        assert_eq!(setup.text(), existing);
    }

    // User disabled our entry with enabled:false -> treated as Own, never overwritten.
    let setup = Setup::with(FILLED);
    setup.apply(true).unwrap();
    let disabled = setup.text().replace("\"stack_with_default\": true", "\"stack_with_default\": true, \"enabled\": false");
    setup.write(&disabled);
    assert_eq!(setup.apply(true), Ok(StatusLineState::Own));
    assert!(!is_on(&setup.data()));
    assert_eq!(setup.text(), disabled);

    // User added padding:1 while keeping our command -> still active, never overwritten or deleted.
    let setup = Setup::with(FILLED);
    setup.apply(true).unwrap();
    let padded = setup.text().replace("\"stack_with_default\": true", "\"stack_with_default\": true, \"padding\": 1");
    setup.write(&padded);
    assert_eq!(setup.apply(true), Ok(StatusLineState::Active));
    assert!(is_on(&setup.data()));
    assert_eq!(setup.apply(false), Ok(StatusLineState::Off));
    assert_eq!(setup.text(), padded);
}

#[test]
fn invalid_json_is_not_touched_and_turning_off_drops_stored_limits() {
    for bad in ["{ broken", "", "[]"] {
        let setup = Setup::with(bad);
        assert!(setup.apply(true).unwrap_err().contains("not valid JSON"));
        assert_eq!(setup.text(), bad);
    }

    let setup = Setup::with(FILLED);
    setup.apply(true).unwrap();
    let payload = r#"{"quota":{"gemini-weekly":{"remaining_fraction":0.8,"reset_in_seconds":3600}}}"#;
    assert!(capture(&setup.data(), payload.as_bytes(), 1_780_000_000).is_some());
    let mut names: Vec<_> = fs::read_dir(setup.data()).unwrap().map(|entry| entry.unwrap().file_name()).collect();
    names.sort();
    assert_eq!(names, [LIMITS_FILE, RECORD_FILE]);
    setup.apply(false).unwrap();
    assert_eq!(fs::read_dir(setup.data()).unwrap().count(), 0);
}

#[test]
fn agy_settings_path_and_quoting_cover_linux_and_windows() {
    assert_eq!(settings_path_str("/home/dev", false), "/home/dev/.gemini/antigravity-cli/settings.json");
    assert_eq!(
        settings_path_str(r"C:\Users\dev", true),
        r"C:\Users\dev\.gemini\antigravity-cli\settings.json"
    );

    // POSIX (sh -c)
    assert_eq!(
        capture_command("/opt/my app/yerminal", "/home/o'x/data", false).unwrap(),
        r"'/opt/my app/yerminal' --agy-usage-capture '/home/o'\''x/data'"
    );

    // Windows (cmd /c): plain paths use bare backslashes; spaces/parens go via PowerShell.
    assert_eq!(
        capture_command(r"C:\Apps\yerminal.exe", r"C:\Data\dev.x\agent-usage", true).unwrap(),
        r"C:\Apps\yerminal.exe --agy-usage-capture C:\Data\dev.x\agent-usage"
    );
    assert_eq!(
        capture_command(r"C:\Program Files (x86)\y\yerminal.exe", r"C:\Data", true).unwrap(),
        "powershell.exe -NoProfile -Command \"& 'C:/Program Files (x86)/y/yerminal.exe' --agy-usage-capture 'C:/Data'\""
    );
    for unsafe_path in [
        r"C:\a$b\y.exe",
        r"C:\a`b\y.exe",
        r"C:\a'b\y.exe",
        "C:\\a\u{2019}b\\y.exe",
        r"C:\%A%\y.exe",
        r"C:\a&b\y.exe",
        r"C:\a!b\y.exe",
    ] {
        assert_eq!(capture_command(unsafe_path, r"C:\Data", true), None, "{unsafe_path}");
    }
}

#[test]
fn agy_linked_settings_stays_a_link_and_new_exe_updates_only_own_entry() {
    let mut setup = Setup::new();
    let target = setup.dir.path().join("dotfiles-agy.json");
    fs::write(&target, FILLED).unwrap();
    fs::create_dir_all(setup.file().parent().unwrap()).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&target, setup.file()).unwrap();
    #[cfg(windows)]
    if std::os::windows::fs::symlink_file(&target, setup.file()).is_err() {
        return;
    }
    assert_eq!(setup.apply(true), Ok(StatusLineState::Active));
    assert!(fs::symlink_metadata(setup.file()).unwrap().is_symlink());
    let old = setup.command();

    setup.exe = PathBuf::from(if cfg!(windows) { r"D:\New\yerminal.exe" } else { "/new/yerminal" });
    assert_eq!(setup.apply(true), Ok(StatusLineState::Active));
    assert_ne!(setup.command(), old);
    assert!(setup.command().contains(if cfg!(windows) { r"D:\New\" } else { "/new/" }));

    assert_eq!(setup.apply(false), Ok(StatusLineState::Off));
    assert_eq!(fs::read_to_string(&target).unwrap(), FILLED);
}
