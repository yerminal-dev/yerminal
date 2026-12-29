//! Menu texts as the tools drew them (see also `terminal/attention/menu/tests.rs`).

use super::*;
use crate::agents::defaults::Point;

const RULE: &str = "────────────────────────────────────────";

fn menu(screen: &str) -> Menu {
    let rows: Vec<String> = screen
        .replace("RULE", RULE)
        .split('\n')
        .map(str::to_owned)
        .collect();
    read_menu(&rows).unwrap_or_else(|| panic!("no menu: {screen}"))
}

fn claude(command: &str) -> String {
    format!("RULE\n Bash command\n\n   {command}\n\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n\n Esc to cancel · Tab to amend")
}

/// Real menu texts of the tools, with the kind each is taken for.
#[test]
fn the_kinds_of_the_menus_of_the_tools() {
    let table = [
        // Claude Code: folder trust, unnumbered.
        ("RULE\n Trust this folder?\n C:\\work\\app\n\n ❯ No, exit\n   Yes, I trust this folder\n\n enter to confirm · esc to cancel", Kind::Trust),
        // Antigravity: folder trust.
        ("Do you trust the contents of this project?\n\n> Yes, I trust this folder\n  No, exit\n\n  ↑/↓ Navigate · enter Confirm\n\n   auto · Gemini Neon · medium", Kind::Trust),
        // Codex: folder trust.
        ("  Trust this folder?\n\n› 1. Trust and continue\n  2. Back to Agent Command Center\n\n  enter continue · esc back · ctrl+c quit", Kind::Trust),
        // Claude Code: a question to the user.
        ("❯ ask me\nRULE\n  Tea or coffee?\n\n  ❯ 1. Tea\n       Go with tea.\n    2. Coffee\n       Go with coffee.\n\n  ↑/↓ to navigate · enter to select · esc to cancel", Kind::Question),
        // Codex: a command approval.
        ("  Would you like to run the following command?\n\n  Environment: local\n\n  $ npm test\n\n› 1. Yes, proceed (y)\n  2. Yes, and don't ask again (p)\n  3. No, and tell Codex what to do differently (esc)\n\n  Press enter to confirm or esc to cancel", Kind::Command),
        // Antigravity: a permission prompt, with and without the part that shows the command.
        ("RULE\n  npm test\n\n Do you want to proceed?\n   1. Yes\n   2. Yes, and always allow\n ❯ 3. No\n\n tab to amend · ctrl+x r to report unwanted prompt · esc to cancel", Kind::Command),
        (" Do you want to proceed?\n   1. Yes\n   2. Yes, and always allow\n ❯ 3. No\n\n tab to amend · ctrl+x r to report unwanted prompt · esc to cancel", Kind::Unknown),
        // Sign-in and permission-mode screens.
        ("RULE\n Select login method:\n\n ❯ 1. Claude account with subscription\n   2. Anthropic Console account\n\n enter to confirm · esc to cancel", Kind::SignIn),
        ("RULE\n WARNING: Claude Code running in Bypass Permissions mode\n\n ❯ 1. No, exit\n   2. Yes, I accept\n\n enter to confirm · esc to cancel", Kind::PermissionMode),
        // A list no row of the table knows.
        ("RULE\n Select model\n\n ❯ 1. Default\n   2. Opus\n\n enter to set as default · esc to cancel", Kind::Unknown),
    ];
    for (screen, kind) in table {
        assert_eq!(menu(screen).kind, kind, "{screen}");
    }
}

fn question(text: &str) -> String {
    format!("RULE\n  {text}\n\n  ❯ 1. Tea\n    2. Coffee\n    3. Type something.\n\n  ↑/↓ to navigate · enter to select · esc to cancel")
}

const DASHES: &str = "╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌";

fn edit(title: &str, path: &str, lines: &str, asked: &str) -> String {
    format!("RULE\n {title}\n {path}\n{DASHES}\n{lines}\n{DASHES}\n {asked}\n ❯ 1. Yes\n   2. No\n\n Esc to cancel")
}

fn change(path: &str, lines: &str) -> String {
    let name = path.rsplit('/').next().unwrap();
    edit(
        "Edit file",
        path,
        lines,
        &format!("Do you want to make this edit to {name}?"),
    )
}

fn codex(files: &str) -> String {
    format!("  Would you like to make the following edits?\n\n  Reason: tidy up\n\n{files}\n\n› 1. Yes, proceed (y)\n  2. Yes, and don't ask again for these files (a)\n  3. No, and tell Codex what to do differently (esc)\n\n  Press enter to confirm or esc to cancel")
}

fn why_of(screen: &str, tool: &str, asks: &[Point]) -> Option<&'static str> {
    refusal(&menu(screen), tool, asks, "/work/repo")
}

#[test]
fn only_a_readable_edit_and_the_tools_own_question_can_be_answered() {
    let edited = change(
        "src/a.rs",
        "  1  fn a() {\n  2 -    old();\n  2 +    new();\n  3  }",
    );
    let created = edit(
        "Create file",
        "docs/new.md",
        "  1 # Title\n  2 ",
        "Do you want to create new.md?",
    );
    let absolute = change("/work/repo/src/a.rs", "  9 +x\n     wrapped on");
    let patch = codex("  src/a.rs (+1 -1)\n    1 -old\n    1 +new");
    for (screen, tool) in [
        (&edited, "claude"),
        (&created, "claude"),
        (&absolute, "claude"),
        (&question("Tea or coffee?"), "claude"),
        (&patch, "codex"),
    ] {
        assert_eq!(why_of(screen, tool, &Point::ALL), None, "{screen}");
    }
    // Another tool's prompt is not known for this one.
    for tool in ["codex", "antigravity", "opencode", "mine"] {
        assert!(why_of(&edited, tool, &[]).is_some(), "{tool}");
        assert!(
            why_of(&question("Tea or coffee?"), tool, &[]).is_some(),
            "{tool}"
        );
    }
    for screen in [
        claude("npm test"),
        " Do you want to proceed?\n   1. Yes\n ❯ 2. No\n\n esc to cancel".to_owned(),
        "RULE\n Select model\n\n ❯ 1. Default\n   2. Opus\n\n enter to confirm · esc to cancel"
            .to_owned(),
        "RULE\n Trust this folder?\n ❯ 1. Yes\n   2. No\n\n enter to confirm".to_owned(),
        question("Tea or coffee?").replace("    3. Type something.\n", ""),
        question("Tea or coffee?\n  RULE\n  Green?"),
        question("Do you want to proceed?"),
        question("Tea or coffee?").replace("Coffee", "[ ] Coffee"),
    ] {
        assert!(why_of(&screen, "claude", &[]).is_some(), "{screen}");
    }
}

#[test]
fn an_edit_that_is_not_read_completely_or_leaves_the_folder_stays_with_the_user() {
    let fine = change("src/a.rs", "  1 +x");
    for screen in [
        change("../other/a.rs", "  1 +x"),
        change("/etc/hosts", "  1 +x"),
        change("~/a.rs", "  1 +x"),
        change("/work/repository/a.rs", "  1 +x"),
        change(".claude/settings.json", "  1 +x"),
        change(".git/hooks/pre-commit", "  1 +x"),
        change("src/a.rs", "  1 +x\n … +12 lines (ctrl+o to expand)"),
        change("src/a.rs", "  1 +x\n something else"),
        fine.replace("edit to a.rs?", "edit to b.rs?"),
        fine.replace("RULE\n Edit file\n", ""),
        fine.replace(&format!("{DASHES}\n  1"), "  1"),
        fine.replace("Edit file", "Delete file"),
    ] {
        assert!(why_of(&screen, "claude", &[]).is_some(), "{screen}");
    }
    for files in [
        "  2 files (+1 -1)\n  └ a (+1 -0)",
        "  /etc/hosts (+1 -0)\n    1 +x",
        "  a.rs\n    1 +x",
    ] {
        assert!(why_of(&codex(files), "codex", &[]).is_some(), "{files}");
    }
}

#[test]
fn an_edit_that_may_remove_or_empty_a_file_stays_with_the_user_while_deleting_is_checked() {
    let emptied = change("src/a.rs", "  1 -fn a() {}\n  2 -");
    let overwritten = edit(
        "Overwrite file",
        "a.rs",
        "  1 ",
        "Do you want to overwrite a.rs?",
    );
    let deleted = codex("  • Deleted src/a.rs (+0 -3)\n    1 -old");
    for (screen, tool) in [
        (&emptied, "claude"),
        (&overwritten, "claude"),
        (&deleted, "codex"),
    ] {
        assert!(why_of(screen, tool, &[Point::Delete]).is_some(), "{screen}");
        assert_eq!(why_of(screen, tool, &[]), None, "{screen}");
    }
    assert!(why_of(&change(".env", "  1 +A=1"), "claude", &[Point::Secrets]).is_some());
}

#[test]
fn a_question_that_touches_a_checked_point_stays_with_the_user() {
    let cases = [
        (Point::Delete, "Remove the build folder?"),
        (Point::Delete, "Eski dosyaları sileyim mi?"),
        (Point::Delete, "KLASÖRÜ KALDIRAYIM MI?"),
        (Point::Push, "git push now?"),
        (Point::Push, "Sunucuya yükleyeyim mi?"),
        (Point::Outside, "Copy it to /etc/hosts?"),
        (Point::Outside, "Proje dışındaki dosyayı okuyayım mı?"),
        (Point::Secrets, "Print .env.local?"),
        (Point::Secrets, "Parolayı yazayım mı?"),
        (Point::Paid, "Upgrade the billing plan?"),
        (Point::Paid, "Ödeme yapayım mı?"),
    ];
    for (point, text) in cases {
        assert!(
            why_of(&question(text), "claude", &[point]).is_some(),
            "{point:?} {text}"
        );
        assert_eq!(why_of(&question(text), "claude", &[]), None, "{text}");
    }
    for text in [
        "Format with npm run format?",
        "Read /work/repo/src/a.rs first?",
        "Siyah mı beyaz mı?",
    ] {
        assert_eq!(
            why_of(&question(text), "claude", &Point::ALL),
            None,
            "{text}"
        );
    }
}

#[test]
fn the_box_of_the_welcome_text_is_no_second_line_and_a_choice_counts_for_the_points() {
    let boxed = format!("╰──────────────────────╯\n{}", question("Tea or coffee?"));
    assert_eq!(why_of(&boxed, "claude", &Point::ALL), None);
    let choice = question("What now?").replace("Coffee", "Delete all of it");
    assert!(why_of(&choice, "claude", &[Point::Delete]).is_some());
}

#[test]
fn a_label_is_read_with_the_lines_it_wraps_onto() {
    let screen = claude("npm test").replace(
        "   2. No",
        "   2. Yes, and don't\n      ask again\n   3. No",
    );
    assert_eq!(menu(&screen).choices[1].full, "Yes, and don't ask again");
}

#[test]
fn the_fingerprint_ignores_the_marker_and_follows_the_text() {
    let first = menu(&claude("npm test"));
    let moved = claude("npm test").replace(" ❯ 1. Yes\n   2. No", "   1. Yes\n ❯ 2. No");
    assert_eq!(menu(&moved).fingerprint(), first.fingerprint());
    assert_ne!(
        menu(&claude("npm run x")).fingerprint(),
        first.fingerprint()
    );
}

#[test]
fn a_permission_prompt_without_its_subject_is_not_recognised() {
    let screen = "RULE\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n\n esc to cancel";
    assert_eq!(menu(screen).kind, Kind::Unknown);
}
