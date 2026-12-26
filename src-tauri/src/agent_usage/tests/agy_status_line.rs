use super::super::agy_limits::{
    capture, parse_capture_args, CAPTURE_B64_FLAG, CAPTURE_FLAG, LIMITS_FILE,
};
use super::super::agy_status_line::{
    apply, capture_command, is_on, is_own_entry, settings_path, settings_path_str, windows_cmd_for,
    RECORD_FILE,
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

    // User removed stack_with_default or set it to false -> theirs, must be left alone on on & off.
    for customized_fn in [
        |cmd: &str| serde_json::json!({ "colorScheme": "dark", "statusLine": { "command": cmd } }),
        |cmd: &str| serde_json::json!({ "colorScheme": "dark", "statusLine": { "type": "command", "command": cmd } }),
        |cmd: &str| serde_json::json!({ "colorScheme": "dark", "statusLine": { "command": cmd, "stack_with_default": false } }),
    ] {
        let setup = Setup::with(FILLED);
        setup.apply(true).unwrap();
        let cmd = setup.command();
        let customized = customized_fn(&cmd);
        assert!(!is_own_entry(&customized["statusLine"], &cmd));
        let text = serde_json::to_string_pretty(&customized).unwrap();
        setup.write(&text);
        assert_eq!(setup.apply(true), Ok(StatusLineState::Active));
        assert_eq!(setup.text(), text);
        assert_eq!(setup.apply(false), Ok(StatusLineState::Off));
        assert_eq!(setup.text(), text);
    }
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

    // POSIX (sh -c) form stays unchanged.
    assert_eq!(
        capture_command("/opt/my app/yerminal", "/home/o'x/data", false).unwrap(),
        r"'/opt/my app/yerminal' --agy-usage-capture '/home/o'\''x/data'"
    );

    // Windows (cmd /c): quote-free, no PowerShell, base64url-encoded data folder, verbatim prefix stripped.
    let extract_dir = |cmd: &str| -> PathBuf {
        let parts: Vec<String> = cmd.split_whitespace().map(str::to_owned).collect();
        let flag_idx = parts.iter().position(|part| part == CAPTURE_B64_FLAG).expect("b64 flag");
        parse_capture_args(&[
            "yerminal.exe".to_owned(),
            parts[flag_idx].clone(),
            parts[flag_idx + 1].clone(),
        ])
        .expect("decoded dir")
    };

    let plain = capture_command(r"C:\Apps\yerminal.exe", r"C:\Data\dev.x\agent-usage", true).unwrap();
    assert!(!plain.contains('"') && !plain.contains("powershell"));
    assert!(plain.starts_with(r"C:\Apps\yerminal.exe --agy-usage-capture-b64 "));
    assert_eq!(extract_dir(&plain), PathBuf::from(r"C:\Data\dev.x\agent-usage"));

    // Spaces, parentheses, apostrophes, &, non-ASCII, and verbatim \\?\ prefixes on both exe and dir.
    let cases = [
        (
            r"C:\Program Files\yerminal\yerminal.exe",
            r"C:\Users\Jane Doe\AppData\Roaming\yerminal\agent-usage",
            r"cd /d C:\Program Files\yerminal && .\yerminal.exe --agy-usage-capture-b64 ",
            r"C:\Users\Jane Doe\AppData\Roaming\yerminal\agent-usage",
        ),
        (
            r"C:\Program Files (x86)\O'Brien & Co\yerminal.exe",
            r"C:\Users\O'Brien & Co (1)\100% Data\éñ",
            r"cd /d C:\Program Files ^(x86^)\O'Brien ^& Co && .\yerminal.exe --agy-usage-capture-b64 ",
            r"C:\Users\O'Brien & Co (1)\100% Data\éñ",
        ),
        (
            r"\\?\C:\Users\José 日本\yerminal.exe",
            r"\\?\C:\Users\José 日本\AppData\agent-usage",
            r"cd /d C:\Users\José 日本 && .\yerminal.exe --agy-usage-capture-b64 ",
            r"C:\Users\José 日本\AppData\agent-usage",
        ),
        (
            r"C:\Users\O'Brien\yerminal.exe",
            r"C:\Data",
            r"C:\Users\O'Brien\yerminal.exe --agy-usage-capture-b64 ",
            r"C:\Data",
        ),
        (
            r"C:\a^b,c;d=e\yerminal.exe",
            r"C:\Data",
            r"cd /d C:\a^^b^,c^;d^=e && .\yerminal.exe --agy-usage-capture-b64 ",
            r"C:\Data",
        ),
        (
            r"C:\a&b.exe",
            r"C:\Data",
            r"cd /d C:\ && .\a^&b.exe --agy-usage-capture-b64 ",
            r"C:\Data",
        ),
    ];
    for (exe, dir, expected_prefix, expected_dir) in cases {
        let cmd = capture_command(exe, dir, true).unwrap_or_else(|| panic!("expected Some for {exe} / {dir}"));
        assert!(!cmd.contains('"'), "must be quote-free: {cmd}");
        assert!(!cmd.to_ascii_lowercase().contains("powershell"), "must avoid PowerShell: {cmd}");
        assert!(!cmd.ends_with('\\'), "must not end with backslash: {cmd}");
        assert!(cmd.contains(CAPTURE_FLAG), "must still contain capture flag: {cmd}");
        assert!(cmd.starts_with(expected_prefix), "got {cmd}, expected prefix {expected_prefix}");
        assert_eq!(extract_dir(&cmd), PathBuf::from(expected_dir));
    }

    // Refuse only what genuinely cannot be expressed safely in cmd /c without quotes.
    for unsafe_exe in [
        r"C:\%TEMP%\yerminal.exe",
        r"C:\a!b\yerminal.exe",
        "C:\\a\"b\\yerminal.exe",
        r"C:\a|b\yerminal.exe",
        r"C:\a<b\yerminal.exe",
        r"C:\a>b\yerminal.exe",
        r"C:\a?b\yerminal.exe",
        r"C:\a*b\yerminal.exe",
        "C:\\a\nb\\yerminal.exe",
        r"C:\Apps\my yerminal.exe",
        r"\\server\my share\yerminal.exe",
    ] {
        assert_eq!(capture_command(unsafe_exe, r"C:\Data", true), None, "{unsafe_exe}");
    }
    assert_eq!(windows_cmd_for("", "arg"), None);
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

#[cfg(windows)]
#[test]
fn windows_cmd_runs_from_spaced_folder_with_piped_stdin_under_both_escaping_modes() {
    use std::io::Write;
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};

    let system_root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let source_exe = PathBuf::from(system_root).join("System32").join("findstr.exe");
    assert!(source_exe.is_file(), "missing {}", source_exe.display());

    let temp = tempfile::tempdir().unwrap();
    let spaced_dir = temp.path().join("space dir (1) & o'brien");
    fs::create_dir_all(&spaced_dir).unwrap();
    let copied_exe = spaced_dir.join("findstr.exe");
    fs::copy(&source_exe, &copied_exe).unwrap();

    let exe_str = crate::display_path::simplified(&copied_exe).to_string_lossy().into_owned();
    let data_dir = temp.path().join("data dir & (x)");
    let data_str = crate::display_path::simplified(&data_dir).to_string_lossy().into_owned();

    // Verify the full capture_command form and its prefix match windows_cmd_for.
    let full_cmd = capture_command(&exe_str, &data_str, true).expect("capture_command");
    assert!(!full_cmd.contains('"'));
    let run_cmd = windows_cmd_for(&exe_str, "quota").expect("windows_cmd_for");
    assert!(!run_cmd.contains('"'));
    assert_eq!(
        full_cmd.split(" --agy-usage-capture-b64 ").next(),
        run_cmd.strip_suffix(" quota")
    );

    let payload = "{\"quota\":{\"gemini-5h\":0.5}}\r\n";

    // 1. Ordinary argument escaping (outer quotes added by Rust/Go/etc.).
    let mut child_escaped = Command::new("cmd")
        .args(["/c", &run_cmd])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn cmd /c (escaped)");
    child_escaped.stdin.take().unwrap().write_all(payload.as_bytes()).unwrap();
    let out_escaped = child_escaped.wait_with_output().unwrap();
    assert!(
        out_escaped.status.success(),
        "escaped failed: stderr={}",
        String::from_utf8_lossy(&out_escaped.stderr)
    );
    assert!(
        String::from_utf8_lossy(&out_escaped.stdout).contains("{\"quota\":{\"gemini-5h\":0.5}}"),
        "escaped stdout={}",
        String::from_utf8_lossy(&out_escaped.stdout)
    );

    // 2. Raw command line (no outer quotes around the command string).
    let mut child_raw = Command::new("cmd")
        .arg("/c")
        .raw_arg(&run_cmd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn cmd /c (raw_arg)");
    child_raw.stdin.take().unwrap().write_all(payload.as_bytes()).unwrap();
    let out_raw = child_raw.wait_with_output().unwrap();
    assert!(
        out_raw.status.success(),
        "raw_arg failed: stderr={}",
        String::from_utf8_lossy(&out_raw.stderr)
    );
    assert!(
        String::from_utf8_lossy(&out_raw.stdout).contains("{\"quota\":{\"gemini-5h\":0.5}}"),
        "raw_arg stdout={}",
        String::from_utf8_lossy(&out_raw.stdout)
    );
}
