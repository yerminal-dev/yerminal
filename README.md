English | [Türkçe](README.tr.md)

# yerminal

<p align="center">
  <strong>A desktop workspace for running several AI coding agents side by side.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/platform-Windows-0078D4?logo=windows11&logoColor=white" alt="Windows" />
  <img src="https://img.shields.io/badge/built%20with-Tauri%202-FF1313?logo=tauri&logoColor=white" alt="Tauri 2" />
  <img src="https://img.shields.io/badge/frontend-React%2019-61DAFB?logo=react&logoColor=white" alt="React 19" />
  <img src="https://img.shields.io/badge/license-MIT-green.svg" alt="MIT License" />
</p>

yerminal is a desktop app for Windows and Linux, for developers who run several AI coding agents, such as Claude Code and Codex CLI, at the same time. Each agent or shell gets its own PTY-backed terminal. They sit in one window next to a file explorer, a Monaco code editor, Git tools, and the web apps you keep open while you work. Open a folder, arrange your terminals, and keep the code and the diffs in view while the agents work.

## Features

- **Terminal workspace**: PowerShell, Bash, or Zsh sessions, each in its own pane (on Linux, your `$SHELL`). Tile them with the Split layout, or watch them in the Free layout, an orbit view with one card per terminal. Closing a terminal also stops the processes it started.
- **Terminal groups**: group terminals in the sidebar, for example agents in one group and dev servers or logs in another.
- **Agent profiles**: Claude Code, Codex CLI, Antigravity CLI, Kimi Code and OpenCode are included (see [Supported agents](#supported-agents)). Add your own agents (command and arguments) in `agents.toml`.
- **Sub-agents**: an agent can open other agents in linked terminals, shown as a tree in the sidebar (see [Sub-agents](#sub-agents)).
- **Resource usage**: CPU and memory for each session, shown in a strip at the bottom of the workspace.
- **Agent usage**: an optional sidebar panel that shows local usage for Codex CLI and Claude Code, and the 5-hour and weekly limits of Claude Code, Codex CLI and Antigravity CLI.
- **Editor**: Monaco editor with file tabs, autosave, a file explorer, Ctrl+P quick open for files and folders, and image preview. Razor (`.razor`, `.cshtml`) is enabled by default, and XML (`.csproj`, `.props`, `.targets`) can be enabled in Settings.
- **Git**: stage, unstage, discard, and commit, including stage all, unstage all, and discard all or per folder; a side-by-side diff view; branch checkout, create, rename, delete, and merge with conflict resolution; fetch, pull, and push; publish a branch, optionally creating a GitHub repository with the GitHub CLI; a commit history graph with per-commit files, diffs, and read-only file snapshots.
- **Apps panel**: a right-side dock that hosts YouTube Music, YouTube, and X as app windows, plus your own apps (a local `.exe` on Windows, an installed application on Linux).
- **Workspace**: custom title bar, collapsible tool sidebar with optional auto-hide, in-app version notes, interface size settings, and dark themes.

## Usage

### Terminals and groups

Terminals live in groups in the sidebar. Use a group's `+` button to add a terminal to it, and click a group's name to rename it. The **Split** layout tiles the terminals in the workspace, and a single terminal fills the whole area. Use **Split right** in a pane's menu to create a new terminal beside it. When you open a terminal, you can pick a subfolder of a workspace folder as its working directory, or search for it by name or path. Selecting a terminal in another group focuses that terminal.

The **Free** layout is an orbit view: each terminal is a card that circles with its group, and sub-agents circle their parent. Click a card to open its terminal, or a group's name to rename it. A card you drag returns to its orbit when you release it, and you can minimise cards to a dock, pause the orbit, or change its speed. **Ctrl+wheel** zooms around the pointer, the percentage button returns to 100%, and a zoomed view can be dragged.

In a terminal, **Ctrl+Shift+C** copies the selection and **Ctrl+Shift+V** pastes. In a program that uses the mouse, hold **Shift** while you select.

### Sub-agents

With the [`@yerminal/agents-mcp`](https://github.com/yerminal-dev/agents-mcp) server installed, an agent in a yerminal terminal can start sub-agents, hand them tasks, read their screens, and wait for their reports. Each sub-agent runs in its own terminal that you can type into, nested under its parent in the sidebar. Sub-agents can start their own.

The parent can choose a model and a permission level: `ask`, `edits`, `auto`, or `full`. Which levels work depends on the agent profile, and a sub-agent cannot give its own sub-agents a higher level than it has. `full` turns off all permission prompts. The **Agents help** button in the Terminal panel lists each agent's models and the command for each level.

**Settings → Terminal → Sub-agents** holds your defaults: the permission level (`ask` unless you change it), who answers a sub-agent's questions (you, the main agent, or nobody), what it must always ask you about, and the default tool and model. The main agent can answer only Claude Code's own questions. What you always want to be asked about is an instruction to the sub-agent and a word match, not a guarantee.

The parent is told when a sub-agent waits for a confirmation, or stops or stays quiet without a report. For the sub-agent questions and the report tool check, use `@yerminal/agents-mcp` 0.2.0 or newer. On Linux, sub-agents get the `PATH` of your shell.

### Agent usage

Turn on **Agent usage** in Settings to see token use from local Codex CLI and Claude Code logs. To show Claude's or Antigravity's 5-hour and weekly limits, yerminal asks first, then adds a status line command to that tool's `settings.json`. Turning off its limits setting or **Agent usage** removes it, and a status line of your own is never replaced. Claude Code reports these limits for Pro and Max subscriptions, after a reply. **Refresh** reads the Codex and Antigravity limits on demand. The usage popover also shows which Yerminal MCPs the selected tool has, once you allow checking.

### Quick open

Press **Ctrl+P** to search for files and folders by name or path. A file opens in the editor, and a folder is revealed in the explorer. The search covers the active workspace or all workspaces, depending on **Settings → Editor → Quick Open scope**.

### Editor

The file explorer on the left lists the folders of the workspace. Use the **Add folders** button in its header to add more. Long folder paths wrap onto several lines. **New File** and **New Folder** open a name field inside the explorer. Click a file to open it in an editor tab. Image files (PNG, JPG, GIF, WebP, SVG, ICO) open as a preview with zoom, and an SVG can also be edited as text. In the Free layout, each editor pane can be moved and resized, and the **Move file…** menu moves a file to another pane. With **Auto Save** on, edits are saved one second after you stop typing. **Ctrl+S** saves immediately. An open file that changes on disk is reloaded, or flagged if you have unsaved edits, and a deleted one is marked. On Linux, the tab bar has its own scrollbar row, and the mouse wheel scrolls the tabs.

### Git Changes

The **Git Changes** tab shows the staged and unstaged changes of each repository. Stage or unstage files, or use the **+** and **−** buttons in a list header to stage or unstage all of them. Discard a file's changes, or use the **↶** button on a folder or list header to discard the changes in that folder or in all changes. Write a commit message, and commit the staged files. Select a file to see its diff side by side. For a branch without a remote, **Publish** opens a dialog that creates a GitHub repository with the GitHub CLI, or uses a remote URL you enter.

### Git Graph

The **Git Graph** tab lists the commits of the selected branch with the author, date, and commit ID. Select a commit to see the files it changed and their diffs. You can also open a file as it was at that commit. Snapshots are read-only.

### Apps panel

The Apps panel is a dock on the right side of the window. It has one tab for each open app. YouTube Music, YouTube, and X are built in. On Windows each one opens as an app window in Brave, or in Microsoft Edge when Brave is not installed. Use the **Add app** (+) button in the dock to open an app or add your own with a name: on Windows a `.exe` with optional launch arguments, such as the Android emulator's `-avd` option, and on Linux an installed application. You can edit or remove your own apps from the same menu. When you close yerminal while apps are open, it asks whether to close the apps too, keep them open, or cancel.

By default, an app window is **locked to the dock** and fills it. Use the **Free window** button in the dock toolbar to switch the active app to a free window that you can move and resize inside the dock. yerminal remembers this choice for each app. An app that keeps its own aspect ratio is fitted into the dock with its ratio intact instead of being stretched.

On Linux, the panel works in X11 sessions and on GNOME 48 to 50 on Wayland; other Wayland desktops are not supported. On GNOME Wayland it needs a small GNOME Shell extension, which is installed only if you allow it, needs one sign-out, and can be removed in **Settings → Apps**. The built-in apps use Brave, Google Chrome, Chromium, Microsoft Edge, or Vivaldi.

### Design mode

Design mode turns the right side of the window into a design area for an app that is hosted in the Apps panel. Host an app in the design area, then mark elements on the stage, the window title bar, or a browser tab, and describe the change you want. Use **Redesign whole screen** to ask the agent for a full-interface redesign instead of a single fix. You can attach a UI design skill to each project, so redesigns follow the same guidelines every time. Marks are grouped into rounds, and the **Current** and **History** views show the rounds you sent and the changes that were applied.

Agents reach the design area through the [`@yerminal/design-mcp`](https://www.npmjs.com/package/@yerminal/design-mcp) package. The design area lists the install commands for the supported agent CLIs. All install commands register the server at user scope (`claude mcp add -s user`), so it is available in every folder, not just one project.

On Linux, Design mode works in the same sessions as the Apps panel. Picking elements needs desktop accessibility, which yerminal turns on only when you click the button for it; restart a running browser afterwards. Without it, mark areas by hand.

### Settings

Open settings from the **Help & Settings** button at the bottom of the sidebar. The sections are:

- **Appearance**: theme and interface size.
- **Editor**: editor font and size, minimap, Auto Save, and Quick Open scope.
- **Languages**: the editor languages you enable.
- **Explorer**: explorer settings.
- **Terminal**: the default folder and group for new terminals, whether terminals are restored on startup, scrollback length, GPU (WebGL) rendering, Agent usage, Claude and Antigravity limits, and Sub-agents. Turn GPU rendering off if text looks wrong on your graphics card.
- **Apps**: app settings, including the GNOME extension on Linux.
- **MCPs**: which of Yerminal's MCP servers Claude Code, Codex, Antigravity, OpenCode, and Kimi have. Checking is off until you allow it and reads only server names. Connect and Remove, where offered, show the command or change first and wait for your confirmation.
- **Keyboard shortcuts**: the list of shortcuts.

## Supported agents

Each agent is a profile in `agents.toml`. A profile runs as the main agent of a terminal, and as a sub-agent started by another agent (through the `agent_*` tools of the `@yerminal/agents-mcp` server).

| Agent | Profile id | Command | Main agent | Sub-agent |
| --- | --- | --- | --- | --- |
| Claude Code | `claude` | `claude` | yes | yes |
| Codex CLI | `codex` | `codex` | yes | yes |
| Antigravity CLI | `antigravity` | `agy` | yes | yes |
| Kimi Code CLI | `kimi` | `kimi` | not verified yet | not verified yet |
| OpenCode | `opencode` | `opencode` | yes | yes |

GLM and other models are not separate profiles: use them through OpenCode or Claude Code.

A profile can also list its models (`models`, up to 128 names without whitespace) and the flag that selects one (`model_flag`, for example `--model`). `level_notes` (`ask`, `edits`, `auto`, `full`) describes what each permission level does. The bundled `models` lists are a starting point (Kimi Code CLI has none), and your account may not accept every name, so change them in your own `agents.toml`. A user profile without `model_flag` or `level_notes` takes them from the bundled profile with the same id or command, and one without `models` takes them from the profile with the same id.

At start, an unchanged bundled `agents.toml` of an earlier release is replaced with the current one, and a copy is kept. A file you changed stays, and so does one where the new text changes what a profile is permitted to do, which is the case for the file from 0.8.9.

## Install

1. Download the latest build from [GitHub Releases](https://github.com/yerminal-dev/yerminal/releases/latest). On Windows, choose the setup executable (`.exe`) or the MSI installer (`.msi`). On Linux, choose the `.deb` or the `.AppImage`.
2. Open yerminal and select a project folder.
3. Start a shell, or open an agent with the Claude Code or Codex CLI profile.

Requirements and notes:

- **Windows is the main verified platform.** Linux packages (`.deb`, `.AppImage`) are built in CI for Ubuntu 22.04 and newer. macOS builds are not provided.
- On Debian or Ubuntu, install the `.deb` with `sudo apt install ./yerminal-*.deb`. For the AppImage, run `chmod +x yerminal-*.AppImage` and then start it.
- The Apps panel and Design mode work on Windows and on the Linux sessions listed under [Apps panel](#apps-panel).
- The Windows installers are unsigned, so Windows may show a SmartScreen warning.
- Agent profiles run the `command` from `agents.toml`. Install Claude Code or Codex CLI and make sure it is on your `PATH`.
- Fetch, pull, and push use the system `git` executable, so your existing Git credentials keep working.
- The Apps panel needs a supported browser: Brave or Microsoft Edge on Windows.

Each push to `main` runs the release workflow, which creates a GitHub release tagged `v<app-version>-build.<run-number>`. The release is published only after all platform builds succeed. To build the installers yourself, see [Development](#development).

## Tech stack

**Desktop shell**

- [Tauri 2](https://v2.tauri.app): `@tauri-apps/cli` `^2.8.0` and the `tauri` crate `2`, with `@tauri-apps/api` `^2.8.0` in the frontend
- Tauri plugins: `@tauri-apps/plugin-dialog` `^2.8.4` and `@tauri-apps/plugin-opener` `^2.7.3` (JS), `tauri-plugin-dialog` `2.8.4` and `tauri-plugin-opener` `2` (Rust)
- Clipboard plugin: `@tauri-apps/plugin-clipboard-manager` (JS) and `tauri-plugin-clipboard-manager` (Rust)

**Backend (Rust, edition 2021)**

- `portable-pty` `0.9` for pseudo-terminal sessions
- `git2` `0.20` (libgit2) for Git reads and writes
- `sysinfo` `0.40.1` for resource usage
- `notify` `7` for file-system watching
- `toml` `0.9` for `agents.toml`, `serde` `1`, `serde_json` `1`, and `chrono` `0.4`
- `windows-sys` `0.61` for the Windows-only app panel code
- `zbus`, `x11rb` and `atspi` for the Linux Apps panel and Design mode

**Frontend (TypeScript)**

- React `^19.1.0` and React DOM, TypeScript `~5.8.3`
- Vite `^6.3.5` with `@vitejs/plugin-react` `^4.7.0`
- [Monaco Editor](https://microsoft.github.io/monaco-editor/) `0.57.0` for the editor and diff views
- [xterm.js](https://xtermjs.org) `@xterm/xterm` `^5.5.0` with `@xterm/addon-fit` `^0.10.0` for terminals
- `react-resizable-panels` `^2.1.9` for resizable layout
- Geist and Geist Mono fonts (`@fontsource-variable/geist` `^5.3.0`, `@fontsource-variable/geist-mono` `^5.3.0`)

**Tests and CI**

- Vitest `^5.1.0` with jsdom `^31.0.0`, and Testing Library (`@testing-library/react` `^16.3.3`, `@testing-library/user-event` `^14.6.10`, `@testing-library/jest-dom` `^7.0.1`)
- Rust unit tests with `cargo test`
- Desktop smoke tests with `tauri-driver` and Microsoft Edge WebDriver (run locally, not in CI)
- GitHub Actions for CI and release builds

## Project structure

```
src/                        React + TypeScript frontend
  features/
    terminal/               terminal panes, Split layout, groups, resource strip
      orbit/                the Free layout's orbit view
      space/                saved layout mode, output previews and terminal screens
    editor/                 Monaco editor, file tabs, quick open, autosave
    explorer/               file explorer and folder menus
    git/                    Git Changes, Git Graph, branch picker, diff views
    app-panel/              right dock that hosts app windows
    agent-usage/            sidebar panel for local agent usage
    agents/                 sub-agent tree and the Agents help dialog
    ai-setup/               MCP install commands
    bridge/                 app requests sent by agents
    mcps/                   Settings > MCPs and the usage popover line
    design/                 design mode
    settings/               settings dialog
    releaseNotes/           in-app version notes (releases.json)
    workspace/              layout shell, sidebar, menus
  components/               shared UI parts
  shell/                    custom window title bar
  styles/                   themes and global CSS
src-tauri/                  Rust backend (Tauri 2)
  src/lib.rs                app setup; Tauri commands are in src/commands/
  src/commands/             Tauri command handlers
  src/terminal/             PTY sessions, shell detection, agent profiles, Job Object cleanup
  src/agents/               sub-agent start, tracking, and permissions
  src/bridge/               local pipe or socket that the MCP servers talk to
  src/design/               design mode targets and rounds
  src/settings_guard/       asks before accepting settings files changed outside yerminal
  src/git/                  Git reads and writes through libgit2
  src/git_remote/           fetch, pull, and push through the system git, and GitHub publish
  src/git_gate.rs           limits how many Git reads run at once
  src/app_panel/            hosting app windows in the dock (Windows, Linux X11 and GNOME Wayland)
  src/mcps/                 checks and changes Yerminal's MCP entries in agent tools
  linux/                    GNOME Shell extension and desktop file
  src/app_panel_apps/       built-in and user-defined app catalog
  src/app_panel_rescue.rs   gives hosted windows back if yerminal exits unexpectedly
  src/agent_usage/          local Codex CLI and Claude Code usage
  src/workspace_fs/         workspace file access
  src/workspace_watch.rs    file-system watcher for the explorer
  agents.toml               default agent profiles
tests/                      Vitest UI tests, grouped by feature
  e2e/                      Windows desktop smoke tests
  config/                   build and release checks
docs/                       bridge protocol (mcp-bridge-protocol.md) and images
scripts/                    Tauri CLI wrapper (tauri.mjs, tauri.ps1) and the English check
.github/workflows/          CI (ci.yml) and release builds (release.yml)
```

### Where to look

- **Terminal behavior**: `src/features/terminal/TerminalPane.tsx` (xterm.js) and `src-tauri/src/terminal/` (sessions and shells).
- **Agent profiles**: `src-tauri/agents.toml` and `load_agent_profiles` in `src-tauri/src/terminal/profiles.rs`.
- **Sub-agents**: `src-tauri/src/agents/`, `src-tauri/src/bridge/agents.rs`, and `src/features/agents/`.
- **Editor**: `src/features/editor/CodeWorkspace.tsx` and `MonacoCodeEditor.tsx`.
- **Git**: `src/features/git/GitCard.tsx` for the UI, `src-tauri/src/git/` for local operations, and `src-tauri/src/git_remote/` for fetch, pull, and push.
- **App panel**: `src/features/app-panel/AppPanelDock.tsx` for the UI, `src-tauri/src/app_panel/` for window hosting, and `src-tauri/src/app_panel_apps/` for the app catalog.
- **Settings**: `src/features/settings/SettingsDialog.tsx`.
- **Themes**: `src/styles/themes.css`.
- **Release notes**: `src/features/releaseNotes/releases.json`. The app version lives in `package.json`, `src-tauri/tauri.conf.json`, and `src-tauri/Cargo.toml`. `tests/config/release-check.test.ts` checks that they match.
- **Bundled agent profiles at release**: when a release changes `src-tauri/agents.toml`, add a line to `src-tauri/agents-released.sha256` with `sha256sum` of the file (LF line endings) and the release label, and move `LAST_RELEASE` in `src-tauri/src/terminal/profiles/takeover.rs` to that release. `cargo test takeover` fails if `LAST_RELEASE` has no line in that list.

## Development

### Prerequisites

- [Node.js](https://nodejs.org) 22 (the version CI uses)
- The Rust toolchain, installed with [rustup](https://rustup.rs). The Tauri script on Windows expects it in `%USERPROFILE%\.cargo\bin`.
- The [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/) for Windows. Install the Visual Studio Build Tools with the MSVC C++ components. The Tauri script loads the Visual Studio developer shell.
- For MSI packaging, the Windows Script Host optional feature.
- On Linux, the system packages Tauri needs. On Debian or Ubuntu: `sudo apt install build-essential curl wget file patchelf libssl-dev libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev`. On Linux the Tauri script calls the `tauri` CLI directly, so it must be available (it is installed by `npm ci`).

### Run and build

```sh
npm ci
npm run tauri dev                          # run the desktop app in development
npm run frontend:dev                       # Vite dev server only; native commands are not available
npm run build                              # type-check and build the frontend
npm run tauri -- build --bundles nsis,msi  # Windows installers in src-tauri/target/release/bundle/
npm run tauri -- build --bundles deb,appimage  # Linux packages in src-tauri/target/release/bundle/
```

### Tests

```sh
npm run test:run         # UI tests, single run (the same command CI uses)
npm test                 # UI tests in watch mode
npm run release:check    # app version files and version notes must agree
cd src-tauri && cargo test --locked
cd src-tauri && cargo clippy --all-targets --locked
```

Desktop smoke tests run the built Windows executable through `tauri-driver` and Microsoft Edge WebDriver. They do not run in CI. Build the executable with `npm run tauri -- build --no-bundle`, install `tauri-driver` (`cargo install tauri-driver --locked`), and install an Edge driver that matches your Microsoft Edge version. Then run `npm run test:e2e`. By default the script expects `src-tauri/target/release/yerminal.exe` and the drivers in `%USERPROFILE%\.cargo\bin`. Two optional environment variables override this:

- `YERMINAL_E2E_APP`: path to the yerminal executable to test.
- `YERMINAL_E2E_NATIVE_DRIVER`: path to an `msedgedriver.exe` that matches your Edge version, for when the copy in the Cargo bin folder is out of date.

## Contributing

Issues and pull requests are welcome.

- **Branches**: create feature branches from `develop` and open pull requests into `develop`. `main` holds the released code.
- **Commits**: use [Conventional Commits](https://www.conventionalcommits.org) in English, for example `fix(app-panel): keep free window inside the dock`.
- **Language**: code, comments, user-facing text, tests, docs, commits, branches, issues and pull requests are in English. `node scripts/check-english.mjs` (run in CI) fails on Turkish text outside its short allowlist (the translated README and Unicode test fixtures).
- **Tests**: add or update a test before you change behavior. Run `npm run test:run` and `cargo test --locked` before you open a pull request.
- **Larger changes**: open an issue first so we can agree on the approach.
- **Other platforms**: if you run yerminal on Linux or macOS, reports on what breaks are especially valuable.

## Status and limitations

yerminal is an early release, so expect rough edges.

- Windows is the main verified platform. Linux packages are built in CI.
- The Apps panel depends on Brave or Microsoft Edge and on how each app handles its window. Apps that resist being moved or resized may not follow the dock exactly.
- The explorer updates from file-system events. The Git views are not refreshed by file-system events. Use the refresh button in Git Changes to reload them.

## License

[MIT](LICENSE)
