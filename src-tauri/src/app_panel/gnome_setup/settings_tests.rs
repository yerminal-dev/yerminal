use super::settings::{parse_list, print_list};

#[test]
fn setting_lists_survive_reading_and_writing() {
    let list = |items: &[&str]| Some(items.iter().map(|i| i.to_string()).collect::<Vec<_>>());
    assert_eq!(parse_list("@as []"), list(&[]));
    assert_eq!(parse_list("[]"), list(&[]));
    assert_eq!(
        parse_list("['a@x', \"it's\", 'q\\\\\\'']"),
        list(&["a@x", "it's", "q\\'"])
    );
    // Not understood: never written back.
    for text in [
        "",
        "['a'",
        "['a',]",
        "['a' 'b']",
        "[1]",
        "['\\u00e9']",
        "nothing",
    ] {
        assert_eq!(parse_list(text), None, "{text}");
    }
    let odd = list(&["a@x", "it's", "back\\slash", "\"q\"", "a, b"]).unwrap();
    assert_eq!(parse_list(&print_list(&odd)), Some(odd));
    assert_eq!(print_list(&[]), "@as []");
}
