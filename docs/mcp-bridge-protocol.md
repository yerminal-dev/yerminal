# yerminal local bridge protocol

The bridge lets a local helper, such as the MCP server `@yerminal/apps-mcp` (server name
`yerminal-apps`), talk to a running yerminal. This document is the contract for authors of such
helpers. It is written from `src-tauri/src/bridge/`.

## Scope and transport

The bridge is local only. It never listens on the network.

| Platform | Endpoint | Notes |
| --- | --- | --- |
| Windows | Named pipe `\\.\pipe\yerminal-bridge-<user>` (debug builds: `\\.\pipe\yerminal-bridge-<user>-dev`) | `<user>` is `%USERNAME%` with every character outside `[A-Za-z0-9._-]` replaced by `_` (`user` when empty). Remote clients are rejected. One yerminal owns the pipe; a second instance runs without the bridge and retries every 3 seconds in the background. |
| Linux | Unix socket `$XDG_RUNTIME_DIR/yerminal/bridge.sock` (debug builds: `bridge-dev.sock`) | The `yerminal` folder is `0700`, the socket `0600`. Without `XDG_RUNTIME_DIR` there is no bridge. |

### Choosing the endpoint

Release builds serve the plain endpoint above; debug builds (`npm run dev`) serve the `-dev` one, so a development build never collides with an installed release. Every terminal Yerminal starts has the environment variable `YERMINAL_BRIDGE` set to the exact endpoint of that instance (a value the user supplies for the same name wins). A client must use `YERMINAL_BRIDGE` verbatim when it is set and non-empty, and fall back to the platform default of the release build otherwise. The protocol version check is unchanged.

`add_app` is available on Windows only for now. On Linux it answers `unsupported_platform`.

If the endpoint cannot be opened, the client sees a connect failure: yerminal is not running, runs
without the bridge, or the bridge is unsupported on that platform.

## Framing

- One JSON value per line, UTF-8, each line ended by `\n` (a trailing `\r` is ignored). Blank lines are skipped.
- A line is at most 64 KiB (65536 bytes, without the `\n`). A longer line is answered with
  `line_too_long` (id `null`) and the connection is closed.
- Requests on one connection are answered in order, one at a time. Open a second connection for
  parallel work.

Request:

```json
{"id": 1, "method": "list_apps", "params": {}}
```

`id` is required (string or number). `method` is required (string). `params` is optional.

Reply on success, with the same `id`:

```json
{"id": 1, "result": {}}
```

Reply on failure. `id` is the request's id, or `null` when it could not be read. Some errors add
extra fields next to `code` and `message`:

```json
{"id": 1, "error": {"code": "bad_request", "message": "Human-readable text"}}
```

`message` is for people and may change. Clients must branch on `code` (and the extra fields).

## Handshake

The first request of a connection must be `hello`. Any other method before it fails with
`hello_required`. A second `hello` on the same connection fails with `bad_request`.

```json
{"id": 1, "method": "hello", "params": {"protocol": 1, "client": "yerminal-apps", "client_version": "0.1.0"}}
```

```json
{"id": 1, "result": {"protocol": 1, "app_version": "1.2.3", "methods": ["add_app", "list_apps"]}}
```

- `client` is shown to the user in the approval window.
- `methods` lists every method this build serves, sorted (`hello` itself is not listed). Use it to
  detect features; do not call a method that is not listed.
- The protocol version is `1`. If `protocol` differs, the reply is `protocol_mismatch` and the
  server closes the connection:

```json
{"id": 1, "error": {"code": "protocol_mismatch", "message": "...", "update": "mcp", "protocol": 1}}
```

`update` says which side to update: `"yerminal"` when the client's protocol is newer than the app's,
`"mcp"` when it is older. `protocol` is the app's version.

## Methods

### `list_apps`

Lists the apps of the dock, ready-made apps first. Params are ignored.

```json
{"id": 2, "method": "list_apps"}
```

```json
{"id": 2, "result": {"apps": [
  {"id": "terminal", "name": "Terminal", "kind": "builtin", "args": "", "exe_name": ""},
  {"id": "custom-1", "name": "Notepad", "kind": "custom", "args": "--flag", "exe_name": "notepad.exe"},
  {"id": "custom-2", "name": "Docs", "kind": "web", "args": "", "exe_name": ""}
]}}
```

`AppInfo` fields: `id`, `name`, `kind` (`builtin`, `custom` for an executable, or `web`), `args`
(one text, as stored), `exe_name` (file name only; the path is never exposed). The ids above are
illustrative.

### `add_app`

Asks the user to add an app to the dock. Params (unknown fields are rejected):

| Field | Type | Meaning |
| --- | --- | --- |
| `kind` | `"exe"` or `"web"` | Executable or web app. |
| `name` | string | Display name. For `exe` an empty name falls back to the file name. |
| `target` | string | `exe`: full path of an existing local `.exe` (remote drives are refused). `web`: an `http` or `https` address. |
| `args` | string array, optional | `exe` only; a `web` app takes none. Control characters are refused. |

```json
{"id": 3, "method": "add_app", "params": {"kind": "exe", "name": "Notepad", "target": "C:\\Windows\\notepad.exe", "args": ["notes.txt"]}}
```

```json
{"id": 3, "result": {"app": {"id": "custom-3", "name": "Notepad", "kind": "custom", "args": "notes.txt", "exe_name": "notepad.exe"}}}
```

The reply comes only after the user has answered (see below), so allow a read timeout above 60
seconds. Nothing is started by `add_app`: approval only saves the entry.

### `design_get_round`

Params: `project` (absolute path), `n` (optional round number; default the newest open round).
Answers `{"round": {...}}`, and `"skill_name"` (string) next to it when the project has a UI design
skill attached. Without `skill_name` there is no skill. Fails with `not_found` when there is no such
round.

### `design_get_skill`

Params: `project` (absolute path; unknown fields are rejected). Answers the UI design skill of the
project, `{"name": "...", "content": "..."}`, or `null` when none is attached. `content` is the
skill text, or the contents of the skill file read at call time. A file over 64 KB (or not UTF-8
text) fails with `bad_request`; a missing file fails with `not_found`.

```json
{"id": 4, "method": "design_get_skill", "params": {"project": "C:\\work\\app"}}
```

```json
{"id": 4, "result": {"name": "Brand", "content": "Use 8px spacing."}}
```

### `mcps_list`

Read only. Which of Yerminal's MCP servers each agent tool on this computer has, in user scope.
Params are ignored. There is no method that connects or removes a server: only the user can, on
Settings > MCPs.

```json
{"id": 2, "method": "mcps_list"}
```

```json
{"id": 2, "result": {"checking": true, "servers": [
  {"name": "yerminal-agents", "package": "@yerminal/agents-mcp", "summary": "...", "example": "...", "published": true,
   "connected": {"claude": "connected", "codex": "not_connected", "antigravity": "not_installed", "opencode": "unknown", "kimi": "not_installed"}}
]}}
```

- `checking` is `false` until the user allows checking on Settings > MCPs. Then nothing is read and
  every state is `unknown`.
- The tools are `claude`, `codex`, `antigravity`, `kimi` and `opencode`.
- A state is `connected` (an entry with that name exists, whatever command it runs),
  `not_connected`, `not_installed` (the tool's program is not on the user's PATH) or `unknown`
  (checking is off, the tool's config file is broken, unreadable or over 20 MB, or there is no
  absolute home folder).
- `published` is `false` while the package is not on npm.
- Nothing else of a tool's config files is in the answer.

### Sub-agent methods

An agent running in a yerminal terminal can start other agents ("sub-agents") in new terminals,
follow them and read their reports. The caller is the terminal the client process runs in,
found from the process id of the connection; a client outside every terminal gets
`not_in_terminal`. A terminal sees and controls only the sub-agents it started; any other id
answers `not_found`. A sub-agent can start sub-agents of its own, up to the depth set by
`max_depth` in the `[limits]` table of `agents.toml` (default 4); a sub-agent at that depth gets
`depth_limit`. A sub-agent does not inherit its parent's permission level (the default is always
`ask`), but it cannot give its own sub-agents a higher level than it has.
An ancestor can address any of its descendants. No approval window is shown. Sub-agents live in
memory and are forgotten when the app restarts.

An agent object is `{"id", "name", "tool", "status", "started_at", "depth", "parent", "report"?}`:
`tool` is the agent profile id, `started_at` Unix time in milliseconds, `status` one of `running`,
`waiting` (the program waits for input, or shows a question such as a folder trust menu in its
terminal), `reported` and `exited`, `depth` is 1 for a sub-agent of a
terminal and grows by one per level, `parent` is the id of the terminal that started it, and
`report` is `{"status": "done" | "blocked" | "failed", "summary"}` once the sub-agent reported.
It may also have `previous_report` (the report from before the newest `agent_send`), `stopped`
(`true`) with `last_text` (see below) and `can_report` (only ever `false`).

| Method | Params | Result |
| --- | --- | --- |
| `agent_spawn` | `task` (string), `tool` (profile id, default the user's), `cwd` (absolute, or relative to the caller's folder; default the caller's folder), `name` (display name; default the first words of the task), `model` (default the user's), `permission` (`ask`, `edits`, `auto` or `full`; default the user's) | `{"id", "name", "cwd", "tool", "permission", "permission_note"?, "model"}` |
| `agent_list` | `recursive` (boolean, default `true`: every descendant; `false`: only the direct sub-agents) | `{"agents": [agent]}`, oldest first, and `defaults`: the user's sub-agent defaults (see below) |
| `agent_status` | `id` | agent |
| `agent_read` | `id`, `lines` (default 40, at most 200) | `{"text"}`: the last lines of the terminal as plain text |
| `agent_send` | `id`, `text` | `{"sent": true, "unread_report"?}`; types `text`, then Enter as a separate write about 300 ms later. The text arrives as one line: line breaks and other control characters become spaces |
| `agent_answer` | `id`, `token`, and `choice` (as shown, or its number) or `text` | `{"answered"}`; answers the menu of a direct sub-agent, see below |
| `agent_close` | `id` | `{"closed": true}`; closes the sub-agent's terminal and forgets it; with a subtree, `agents` lists the closed descendants |
| `agent_wait` | `ids` (default all direct sub-agents), `timeout_ms` (default and at most 55000) | `{"done": [agent], "running": [agent]}` |
| `agent_report` | `status` (`done`, `blocked` or `failed`), `summary` (at most 8000 characters), `to` (an ancestor agent id; default the parent) | `{"accepted": true}` |
| `agent_ready` | none | `{"accepted": true}`; sent once by the MCP server when it starts. An app without it answers `unknown_method` |

- The user sets the defaults of sub-agents in Settings > Terminal > Sub-agents; no method changes
  them. `agent_list` shows them as `defaults`: `permission`, `answers` (`user`, `main` or `nobody`),
  `always_ask` (the checked points), `tool`, and `model` (`null` for the tool's own). They are the
  values `agent_spawn` uses when it is given none, read at each call, and they are there with no
  sub-agent open. A stored tool that is gone shows as the shipped one, and a model the tool cannot
  take (no `model_flag`) shows as `null`. Shipped: `ask`, the user answers, every "always asks you" point checked, `claude`,
  the tool's own model. A value given in `agent_spawn` wins. A default level above the parent's or
  the profile's `max_permission`, or one the profile has no flags for, is lowered (a given one is
  refused) and `permission_note` says so. The default model applies to the default tool only. The
  task carries one sentence naming the checked points and who answers questions.
- When the user set "Main agent", `agent_read` of a direct sub-agent that shows a menu, and the
  `needs_confirmation` entry of it, hold `menu`: `{"token", "question", "choices"}`, or
  `{"left_to_user"}`. `agent_answer` needs the token of the menu shown now. A token ends as soon
  as that terminal is typed into or prints anything, so a menu that left the screen and came back
  needs a new one. Only questions can be answered: commands, file edits, folder trust, sign-in and
  permission changes always stay with the user.
  - The only menu answered is Claude Code's own question to the user: one line across the screen,
    the title under it, the question, the choices with `Type something.` at their end (`Chat about
    this` may follow) and the key hint as the last line. Anything else there is refused.
  - All its text is checked for the checked points (by English and some Turkish words). This is a
    help, not a guarantee: a rare wording can be missed. Text is entered only while the marker is
    on the text choice.
- `agent_spawn` starts the agent profile in a new terminal with the task as its first prompt, as
  one line, followed by the user's rules for sub-agents and a note to call `agent_report` when
  done. The rules are shortened, or left out, for a task that would not fit with them. A task that
  would still make the command line too long (8000 characters for a `.cmd`/`.bat` shim, 30000
  otherwise) fails with `task_too_long`; an unknown profile with `unknown_profile`; a terminal that already runs
  `max_live_per_parent` sub-agents (`[limits]`, default 16) with `limit_reached` (exited ones do not
  count).
- On Linux and macOS the sub-agent starts without a shell, so the app asks the user's shell for its
  PATH once per run: the shell new terminals start (zsh or bash), started the way they start it
  (interactive, not a login shell), with no terminal, 5 seconds at most. The sub-agent's PATH, also used to find its program, is
  that PATH followed by the missing entries of the app's own, absolute entries only. If the shell
  gives none in time, the app's own PATH stays. No other variable is taken over.
- `model` is 1 to 64 characters of `A-Z a-z 0-9 . _ : / @ -` and does not start with `-`. It goes
  to the program unchanged through the profile's `model_flag` and need not be a listed model; the
  result names it (`tool default` without one). `bad_request` when it is malformed, when the profile has no
  `model_flag`, or when the profile's `args` already fix a model.
- The arguments of the program are, in order: the profile's `model_args` (only with a `model`), its
  `args`, `model_flag` and the model, `approve_args` (at every level), the permission flags,
  `prompt_flag` and the task.
- `permission` sets how much the sub-agent may do without asking: `ask` is the program's default
  (no flags added), `edits` accepts file edits, `auto` lets the program decide what it asks about,
  `full` accepts everything; they rank in this order. The level becomes the
  profile's `permission_args` flags (in `agents.toml`) and sets its `permission_env` variables for
  that level. A sub-agent that asks for a level above its own gets `permission_not_allowed` with
  `reason` `above_parent`; a terminal the user opened has no such bound. A level the
  profile has no flags for fails with `permission_unsupported`, with one exception: a profile that
  does not define `auto` runs it as `edits`. The result then has `permission` `edits` and a
  `permission_note` that says so, and the sub-agent can give its own children at most `edits`.
  A level above the profile's `max_permission` (default `full`) fails with
  `permission_not_allowed` and `reason` `ceiling`. The level does not depend on the folder: every
  level opens in the caller's folder unless `cwd` names another. The level is never
  lowered silently; the result names the level the sub-agent got. A user profile without
  `permission_args` uses those of the bundled profile with the same id; `max_permission` is
  never taken from the bundled profile.
- `agent_wait` returns as soon as a watched sub-agent that had not finished reports or exits, at
  once when none of them is unfinished, and otherwise after `timeout_ms`. In the terminal at the top
  of a tree it also returns when a sub-agent further down opens, and in any parent when a direct
  sub-agent begins to wait for a confirmation, so `done` may be empty: read `new_descendants` and
  `needs_confirmation` and wait again. `done` holds the watched sub-agents that reported, stopped
  or exited, `running` the rest.
- When a sub-agent opens an agent, the terminal at the top of the tree is told once: its next
  successful `agent_*` result has `new_descendants`, a list of `{"id", "name", "tool", "parent",
  "depth"}` (absent when there is nothing new), or, within a second or two even while it is busy, the line
  `"<opener>" opened sub-agent "<name>" (<id>).` is typed into it. Its own direct sub-agents are not
  announced.
- When the program of a sub-agent shows a menu (folder trust, a permission prompt, a question with
  choices), its parent is told once per menu: its next successful `agent_*` result has
  `needs_confirmation`, a list of `{"id", "name"}`, or the line `<name> waits for a confirmation in
  its terminal that only the user can give. See it with agent_read (<id>).` is typed into it. Yerminal
  never answers such a menu. It is recognized by its look (a marked choice above a key hint like
  `enter to confirm`); a program that draws it another way counts as `waiting` after 12 seconds of
  silence, but is not protected from typed lines.
- A sub-agent whose program has waited for input for 20 seconds without a break, shows no menu and
  has not reported since its last instruction has stopped: it gets `stopped` and `last_text` (the
  last 20 lines of its screen, without control characters), `agent_wait` counts it as done, and its
  parent gets the line `<name> stopped without a report. See its last output with agent_read
  (<id>).` once per stop. The line is withdrawn when the parent reads the sub-agent or the program
  goes on. What the user types in that terminal starts the 20 seconds anew. Whether a program waits
  is told by the same signals as for notifications; one that works silently is not waiting.
- A turn too small or short for those signals is covered for sub-agents only: 60 seconds without
  output or input, counted from the start of the turn, also makes it `stopped`, with the line `<name>
  has been quiet for 60 s without a report (it may still be working on something silent). See its
  last output with agent_read (<id>).`, at most once per turn. It stands until the program does real
  work (at least 2 kB of output over 2 seconds) or gets input; a redraw does not end it.
- A sub-agent whose own sub-agents still run is never `stopped`; both times are counted from when the
  last of them has finished (reported, stopped or exited).
- A sub-agent whose program called neither `agent_ready` nor another `agent_*` method within 60
  seconds of its start gets `can_report` `false`. Its parent is told once, with `no_report_tool`, a
  list of `{"id", "name", "note"}`, in its next `agent_*` result, and a stop line says that the
  program has not connected the report tool.
- `agent_send` starts a new turn: the sub-agent is `running` again, its report becomes
  `previous_report` and `stopped` goes, and the next report or stop is announced again. When nothing
  could be typed, nothing changes.
- The line about a report that was still queued for the caller is withdrawn by `agent_send`. So
  that nothing gets lost, a report the caller never got in an `agent_*` result (also one whose line
  was already typed) comes once with the `agent_send` result, as `unread_report`.
- A stop its parent was already told of, by the typed line or in a result, is not told again when
  the 60 seconds for the report tool end afterwards; the next result names it in `no_report_tool`.
- No sub-agent is ever closed on a timer.
- `agent_read` still answers after the sub-agent exited: the last lines its terminal showed.
- `agent_send` to a sub-agent whose program has ended fails with `not_found`, and one that
  shows a menu with `needs_confirmation`; nothing is typed. For a program that just started it waits
  until the first screen is complete (at most 15 seconds).
- Lines typed without a call (reports, opened sub-agents, confirmations) also wait while the user has
  unsent text in the terminal. The keys typed since the last Enter tell that there may be text;
  while a line waits, the input box on the screen decides. Text that is seen there holds the line
  back without a time limit, an empty box lets it through after a few seconds. When the screen shows
  no input box of a known look, the text counts as gone five minutes after the last key.
- Lines are typed only while an agent program runs in the terminal; that is checked right before the
  text and again right before Enter, so a line never becomes a shell command. The screen is checked
  for a menu at the same two moments, so Enter never picks a choice of a recognized menu. In a shell the agent
  is the program that last called an `agent_*` or `design_*` method from it. A line for a terminal
  whose agent ended stays queued until an agent calls from it again; `agent_list`,
  `agent_status` and `agent_wait` keep answering. Characters of a sub-agent's name that a shell
  could act on are left out of typed lines.
- `agent_close` closes the terminal of an own sub-agent and, by default, its whole subtree
  (children before parents; `agents` in the reply lists the closed descendants with their
  `final_text`). Running or finished, it closes the way the user
  closing it does (its process tree is killed and its row leaves the sidebar), withdraws its
  queued line and forgets it: afterwards its id answers `not_found`, and an `agent_wait` on it
  returns. Read the report before closing. A sub-agent cannot close itself or another terminal.
- `agent_report` is called by the sub-agent itself; any other caller gets `not_a_sub_agent`. A
  newer report replaces the older one. The notice goes to the parent unless `to` names an ancestor
  of the sub-agent; any other `to` fails with `bad_request`. While the parent's program waits for input, one line is
  typed into the parent terminal: `<name> finished.`, `<name> is blocked.` or `<name> could not
  finish.`, each followed by `Read its report with agent_status (<id>).`; while it is
  busy the line waits. Reading the report with `agent_status`, `agent_list` or `agent_wait` first
  withdraws the line. A sub-agent that exits without a report queues
  `<name> closed without a report. Read its screen with agent_read (<id>).`; seeing it as exited in
  one of those results withdraws that line too.

The app page gets three events: `agent-spawned` `{"id", "parentId", "name", "profileId",
"workingDirectory"}` when a sub-agent terminal starts, `agent-status` `{"id", "status",
"report"?}` when its status changes, and `agent-closed` `{"id", "parentId"}` when
`agent_close` closed it. Every terminal gets its session id in the
`YERMINAL_SESSION_ID` environment variable, and a sub-agent the id of its parent in
`YERMINAL_PARENT_SESSION_ID` (for diagnostics only; the bridge does not trust them).

```json
{"id": 5, "method": "agent_spawn", "params": {"task": "Run the tests and fix failures", "cwd": "app", "model": "opus", "permission": "edits"}}
```

```json
{"id": 5, "result": {"id": "agent-19a2b3c4d5e-1", "name": "Run the tests and fix failures", "cwd": "C:\\work\\app", "permission": "edits", "model": "opus"}}
```

## Approval flow

1. yerminal validates the params and checks for a duplicate. Failures answer immediately.
2. yerminal opens a small always-on-top approval window that shows the kind, name, target,
   arguments and the `client` name from `hello`.
3. The user approves or cancels. Closing the window counts as cancelling.
4. On approval the entry is saved and returned. On cancel, or after 60 seconds without an answer,
   the call fails with `rejected`.

Only one request waits at a time; a second one gets `busy` at once. Nothing is executed during
approval, and a late click after the timeout cannot approve the request.

## Error codes

| Code | When | Extra fields |
| --- | --- | --- |
| `bad_request` | Line is not valid JSON, is not an object, lacks `id` or `method`, params have the wrong shape or fail validation, or `hello` was sent twice. | |
| `unknown_method` | No method with that name is registered. | |
| `hello_required` | A method other than `hello` came before the handshake. | |
| `protocol_mismatch` | Client protocol differs from the app's. The connection is closed. | `update` (`yerminal` or `mcp`), `protocol` |
| `line_too_long` | Line exceeds 64 KiB. The connection is closed. | |
| `internal_error` | The method failed inside yerminal (including a panic or an approval window that could not open). The connection stays open. | |
| `unsupported_platform` | `add_app` on a platform other than Windows. | |
| `busy` | Another `add_app` is waiting for approval. Retry later. | |
| `rejected` | The user cancelled or closed the window, or nobody answered in time. | `reason`: `cancelled` or `timeout` |
| `duplicate` | The same executable or the same address is already in the list. | |
| `not_in_terminal` | An `agent_*` method from a process that does not run in a yerminal terminal. | |
| `needs_confirmation` | `agent_send` to a sub-agent whose program shows a menu that waits for the user. Nothing was typed. | |
| `menu_changed` | `agent_answer` when the sub-agent no longer shows the menu read under `token`. Nothing was typed. | |
| `left_to_user` | `agent_answer` on a menu only the user may answer. Nothing was typed. | |
| `limit_reached` | `agent_spawn` from a terminal that already runs `max_live_per_parent` sub-agents, or with `max_live_total` running in all (`[limits]`). | |
| `task_too_long` | The `agent_spawn` task does not fit on the command line. | |
| `not_a_sub_agent` | `agent_report` from a terminal that is not a sub-agent. | |
| `depth_limit` | `agent_spawn` from a sub-agent already at `max_depth` (`[limits]` of `agents.toml`). | |
| `unknown_profile` | `agent_spawn` names a `tool` with no agent profile. | |
| `permission_unsupported` | The `agent_spawn` profile has no flags for the asked `permission`. | |
| `permission_not_allowed` | The asked `permission` is above the level of the sub-agent that asks or above the profile's `max_permission`. | `reason`: `above_parent` or `ceiling` |

Clients should treat an unknown `code` as a generic failure.

## Versioning and compatibility

- The protocol version (`1`) is raised only for a breaking change: the wire format or the meaning
  of an existing method or error code.
- Adding a method, an optional param, a result field or an error code does not raise it. Clients
  must ignore unknown result fields and discover methods through `hello.methods`.
- On `protocol_mismatch`, show the user which side to update (`update`) and do not retry.
