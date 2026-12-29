//! Parsing of `model_args` and `permission_env`.

use super::parse_user_profiles;
use crate::agents::permission::{args_for, Level};

fn entry(id: &str, extra: &str) -> String {
    format!("[[agents]]\nid = \"{id}\"\nname = \"N\"\ncommand = \"x\"\n{extra}\n\n")
}

#[test]
fn model_args_and_permission_env_parse_and_default_to_empty() {
    let user = entry(
        "with",
        "model_args = [\"mini\"]\npermission_env = { edits = { A_1 = \"e\" }, full = { _B = \"f\" } }",
    ) + &entry("without", "");
    let (parsed, warnings) = parse_user_profiles(&user);
    assert!(warnings.is_empty(), "{warnings:?}");
    assert_eq!(parsed[0].model_args, ["mini"]);
    assert_eq!(parsed[0].permission_env.edits["A_1"], "e");
    assert_eq!(parsed[0].permission_env.full["_B"], "f");
    assert!(parsed[1].model_args.is_empty());
    assert_eq!(parsed[1].permission_env, Default::default());
}

#[test]
fn profiles_with_unusable_model_args_or_permission_env_are_skipped() {
    let env = |name: &str, value: &str| format!("permission_env = {{ edits = {{ {name} = \"{value}\" }} }}");
    let nine: Vec<String> = (0..9).map(|i| format!("V{i} = \"v\"")).collect();
    let bad = [
        format!("model_args = [{}]", vec!["\"a\""; 33].join(", ")),
        env("lower", "v"),
        env("1A", "v"),
        env(&"A".repeat(65), "v"),
        env("A", &"v".repeat(1025)),
        env("PATH", "v"),
        env("YERMINAL_X", "v"),
        format!("permission_env = {{ full = {{ {} }} }}", nine.join(", ")),
    ];
    for extra in bad {
        let (parsed, warnings) = parse_user_profiles(&entry("bad", &extra));
        assert!(parsed.is_empty(), "{extra}");
        assert_eq!(warnings.len(), 1, "{extra}");
    }
    let limit = env(&"A".repeat(64), &"v".repeat(1024));
    assert_eq!(parse_user_profiles(&entry("limit", &limit)).0.len(), 1);
}

#[test]
fn ask_arguments_and_environment_are_accepted() {
    let user = entry(
        "ask",
        "permission_args = { ask = [\"--standalone\"] }\npermission_env = { ask = { OPENCODE_CONFIG_CONTENT = \"{}\" } }",
    );
    let (parsed, warnings) = parse_user_profiles(&user);
    assert!(warnings.is_empty(), "{warnings:?}");
    assert_eq!(parsed.len(), 1);
    let args = parsed[0].permission_args.clone().unwrap();
    assert_eq!(args_for(Level::Ask, &args, Level::Full), Ok(vec!["--standalone".to_owned()]));
    assert_eq!(parsed[0].permission_env.ask["OPENCODE_CONFIG_CONTENT"], "{}");
}

#[test]
fn too_many_ask_arguments_are_rejected_like_other_levels() {
    let many = vec!["\"--a\""; 33].join(", ");
    let user = entry("bad", &format!("permission_args = {{ ask = [{many}] }}"));
    let (parsed, warnings) = parse_user_profiles(&user);
    assert!(parsed.is_empty());
    assert_eq!(warnings.len(), 1, "{warnings:?}");
    assert!(warnings[0].contains("32"), "{warnings:?}");
}

#[test]
fn a_forbidden_ask_environment_name_is_rejected_like_other_levels() {
    let user = entry("bad", "permission_env = { ask = { PATH = \"v\" } }");
    let (parsed, warnings) = parse_user_profiles(&user);
    assert!(parsed.is_empty());
    assert_eq!(warnings.len(), 1, "{warnings:?}");
    assert!(warnings[0].contains("not allowed"), "{warnings:?}");
}
