//! The command a terminal's first process is started with.

use std::path::Path;

use portable_pty::CommandBuilder;

use super::{session_env, SpawnOptions};

/// `executable` in `cwd` with the app's environment, the session's variables and then those of
/// `options`, which win on a clash.
pub(in crate::terminal) fn session_command(
    id: &str,
    executable: &str,
    options: SpawnOptions,
    cwd: &Path,
) -> CommandBuilder {
    let mut command = CommandBuilder::new(executable);
    command.args(options.args);
    command.cwd(cwd);
    for (key, value) in session_env(id, &crate::bridge::endpoint()) {
        command.env(key, value);
    }
    for (key, value) in options.env {
        command.env(key, value);
    }
    command
}
