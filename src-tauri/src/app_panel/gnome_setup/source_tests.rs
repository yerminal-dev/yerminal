//! The embedded extension against its source folder and its version.
use super::files::FILES;
use super::shell::HOST_VERSION;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::Path;

/// The version of the extension and the digest of its files, see `digest`.
const RELEASED: (u32, &str) = (
    2,
    "c317b99d955a873880070c77d30e46b0ff01dc5000d2dbf72c4aa3471ee3afad",
);

fn digest() -> String {
    let mut hash = Sha256::new();
    for (name, content) in FILES {
        hash.update(format!("{name}\0{}\0", content.len()));
        hash.update(content);
    }
    hash.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// The names in `from './name.js'` and `import('./name.js')`.
fn local_imports(source: &str) -> Vec<&str> {
    let quoted = source.split(['\'', '"']);
    quoted.filter_map(|text| text.strip_prefix("./")).collect()
}

#[test]
fn every_file_of_the_extension_is_embedded() {
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("linux/gnome-extension");
    let mut on_disk: Vec<String> = fs::read_dir(source)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    let mut embedded: Vec<&str> = FILES.iter().map(|(name, _)| *name).collect();
    on_disk.sort();
    embedded.sort();
    assert_eq!(embedded, on_disk);
}

#[test]
fn every_local_import_of_the_extension_is_embedded() {
    let mut found = 0;
    for (name, content) in FILES.iter().filter(|(name, _)| name.ends_with(".js")) {
        for import in local_imports(content) {
            assert!(
                FILES.iter().any(|(file, _)| *file == import),
                "{name} imports {import}, which is not in FILES"
            );
            found += 1;
        }
    }
    assert!(found > 0, "extension.js imports hosted.js");
}

#[test]
fn the_extension_and_yerminal_agree_on_the_version() {
    let (_, script) = FILES
        .iter()
        .find(|(name, _)| *name == "extension.js")
        .unwrap();
    let version = script
        .lines()
        .find_map(|line| line.strip_prefix("const VERSION = ")?.strip_suffix(';'))
        .unwrap();
    assert_eq!(version.parse(), Ok(HOST_VERSION));
}

/// Without a new version a shell that still runs the old files would look up to date.
#[test]
fn changed_extension_files_have_a_new_version() {
    assert_eq!(
        (HOST_VERSION, digest().as_str()),
        RELEASED,
        "The extension changed: raise VERSION in extension.js and HOST_VERSION in shell.rs (once per \
         release is enough), then put the new pair into RELEASED"
    );
}
