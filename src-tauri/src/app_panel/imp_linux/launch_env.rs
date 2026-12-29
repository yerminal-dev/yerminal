use std::ffi::{OsStr, OsString};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::Path;
use std::process::Command;

/// Set by the AppImage runtime about the AppImage itself.
const OWN: [&str; 4] = ["APPDIR", "APPIMAGE", "ARGV0", "OWD"];

/// Keeps what yerminal's own AppImage put into the environment away from a program it starts: that
/// one would load the libraries of the image. Changes nothing for any other kind of install.
pub fn clean(command: &mut Command) {
    let (Some(image), Ok(exe)) = (std::env::var_os("APPDIR"), std::env::current_exe()) else {
        return;
    };
    let image = Path::new(&image);
    // A user may have a variable of that name for something else.
    if !image
        .canonicalize()
        .is_ok_and(|image| runs_in(&image, &exe))
    {
        return;
    }
    for (name, value) in changes(std::env::vars_os(), image) {
        match value {
            Some(value) => command.env(name, value),
            None => command.env_remove(name),
        };
    }
}

pub fn runs_in(image: &Path, exe: &Path) -> bool {
    image.is_absolute() && image != Path::new("/") && exe.starts_with(image)
}

/// The variables to change (None: to leave out). The start script puts folders of the image in front
/// of what the user has in a list; only those entries go.
pub fn changes(
    vars: impl Iterator<Item = (OsString, OsString)>,
    image: &Path,
) -> Vec<(OsString, Option<OsString>)> {
    let change = |(name, value): (OsString, OsString)| {
        if OWN.iter().any(|own| name == *own) {
            return Some((name, None));
        }
        let entries = || value.as_bytes().split(|b| *b == b':');
        let inside = |entry: &[u8]| Path::new(OsStr::from_bytes(entry)).starts_with(image);
        if !entries().any(inside) {
            return None;
        }
        let kept: Vec<&[u8]> = entries().filter(|e| !e.is_empty() && !inside(e)).collect();
        let kept = Some(kept.join(&b':')).filter(|kept| !kept.is_empty());
        Some((name, kept.map(OsString::from_vec)))
    };
    vars.filter_map(change).collect()
}
