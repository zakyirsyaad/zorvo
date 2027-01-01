# Computer use — design

Date: 2026-11-17
Status: looking is built (plan Tasks 1 to 12); acting (Task 13), full screen (Task 14)
and the closing round on a real Mac with real agents (Task 15) are not
Revised 2026-11-21: the driver runs as a private worker and draws an agent cursor (§1, §4, spike 2 in
§6). The first draft used `mcp --direct` and showed no cursor.

## Goal

An agent in a Zorvo session can see and operate apps on the user's own Mac: run and check the app it
is building (a desktop app, the iOS Simulator, a page on localhost) and do tasks in the user's apps
(Finder, Notes, Mail, …). It works in the background by default, so the user keeps using the Mac, and
takes over the whole screen only when it must and only after the user allows it.

Success looks like this, in a Qwen Code session:

1. The user writes "run the app and check that the Save button works".
2. Qwen Code calls `request_access` for Simulator. Zorvo shows a card naming Simulator; the user
   allows it for the session.
3. Qwen Code reads the Simulator window, taps Save and reads the window again, while the user keeps
   typing in another app. The user's pointer does not move.
4. An arrow labelled with the agent's name shows on the Simulator window where Qwen Code acts, and a
   small Zorvo pill at the top of the screen reads "Qwen Code is using Simulator", with Stop.
5. Later in the session Qwen Code uses Simulator again without a card.

## Decisions made with the maintainer

Made on 2026-11-17, after studying browser-use, vercel-labs/agent-browser, Peekaboo, Cua Driver and
openbot.

- **Computer use before browser use.** Browser use is a later feature.
- **The user's real Mac, not a VM.** Agents may use anything on it, within what the user allows.
- **Background first, full screen when needed.** Background actions go through Accessibility and
  per-window capture and never move the user's pointer. Full-screen control moves the real pointer
  and keyboard, needs its own grant, and can always be stopped.
- **Grants are per app and per session.** The agent asks for a list of apps; Zorvo shows a card;
  "Allow for this session" lasts until the session ends. Full screen always asks separately.
- **The engine is Cua Driver, behind a gate Zorvo owns.** trycua's `cua-driver` (Rust, MIT,
  `github.com/trycua/cua`, `libs/cua-driver`) does the capture, Accessibility and input. Agents never
  talk to it: Zorvo's backend is its only client and checks every call. openbot ships the same driver
  but passes calls through unchecked.
- **The driver ships inside Zorvo.app**, not as a download, so a process running as the user cannot
  replace it in the data folder.
- **Zorvo stays signed ad hoc** for now. macOS ties an ad-hoc app's permissions to its exact build, so
  the user must allow Zorvo again after every update; Zorvo detects that and offers to do it
  (§5). Signing with a Developer ID would end this and is the maintainer's call later.
- **Finder, Mail and Messages are fully usable** once allowed, with a warning on the card (§3).
- **An agent cursor shows where each agent acts** (decided 2026-11-21, after spike 2). The driver draws
  it on the window the agent works in; the user's own pointer is never moved for it (§4).

## Out of scope (v1)

Browser page tools (CDP, logged-in profiles), `run_script`, recording, clipboard access, closing
apps, the driver's visual perception extension (AGPL), Windows and Linux, more than one controller of
the full screen at a time, an agent cursor that stays above the user's own windows, and the driver's
cursor themes and motion settings.

## 1. Architecture

```
Agent ── stdio MCP ──▶ zorvo mcp-bridge ──▶ private socket (token + peer check) ──▶ Zorvo backend
                                                                                   ├─ agent_tools (exists)
                                                                                   └─ computer_use (new)
                                                                                       ├─ gate + grants (Rust)
                                                                                       └─ stdio pipe ──▶ cua-driver __private-worker
                                                                                                          (child of Zorvo, inside Zorvo.app)
                                                                                                          ▼
                                                                                              macOS Accessibility, capture, input
```

### Who holds the macOS permissions

macOS TCC grants Screen Recording and Accessibility to a process's *responsible process*: the app at
the top of its launch chain. A child that Zorvo spawns directly asks with Zorvo's grants; a child
launched through LaunchServices, or one whose parent disclaimed responsibility for it, asks as itself.

- **Zorvo holds the grants.** It asks for them itself (`CGRequestScreenCaptureAccess`,
  `AXIsProcessTrustedWithOptions` with the prompt option), only from the user's action in Settings.
- **The driver inherits them.** Zorvo spawns it directly as a private worker with
  `CUA_DRIVER_EMBEDDED=1`, and names itself as the host in the worker's `initialize`, so the driver
  does not disclaim responsibility as the standalone driver does. Spike 2 ran it this way from a
  bundled app: the worker's responsible process was the app, and it reported the app's own grants.
- **The opposite design was rejected:** if the driver held the grants as its own identity, any process
  that runs the driver's binary, an agent's shell included, would get them with no gate.

### Every other process gives them up

Every process Zorvo starts directly would also inherit the grants: agents, their shells and helpers,
`git` (which runs repository hooks an agent can write: `git commit` in `changes.rs`, `git worktree add`
in `worktrees.rs`), the login shell (`env_resolver.rs`, which reads `~/.zprofile`), `gh`, `npm`, the
workspace terminal and sign-in PTYs. An agent could then run `screencapture` or an Accessibility script
from any of them and skip the gate.

- **One spawn path.** Every process Zorvo starts goes through a new `spawn` module. It starts the
  program through a trampoline mode of the Zorvo executable, `zorvo disclaim-exec -- <program>
  <args…>`, which calls `posix_spawn` with `responsibility_spawnattrs_setdisclaim` (looked up with
  `dlsym`; it is not public API) and then becomes or waits for the program, as the spike decides
  (§6). Rust's `Command` and portable-pty cannot set spawn attributes, hence the trampoline. If it
  becomes the program (`POSIX_SPAWN_SETEXEC`), nothing else changes: the pid Zorvo holds is the
  program's. If it must wait, it forwards TERM, INT, HUP, WINCH and QUIT to the program, exits with
  the program's status, and writes the program's pid to a file descriptor Zorvo passes for that alone;
  Zorvo then uses that pid wherever it uses a child's pid today (`AcpConnection::kill`, the shell's kill
  tree, `end_orphaned_sessions`, and the peer check below).
  `main.rs` runs this mode before Tauri starts and before the agent-environment guard: it only takes
  privileges away, so an agent may run it too.
- **Enforced by the compiler.** `clippy.toml` lists `std::process::Command::new` and
  `portable_pty::CommandBuilder::new` as `disallowed-methods`; only `spawn` may call them, with an
  `#[allow]` and a comment. CI already runs clippy with `-D warnings`.
- **Always, not only while computer use is on.** A grant stays with Zorvo after the switch is turned
  off, and a process started before a grant would inherit it the moment it is given. Disclaiming every
  spawn from the release that ships this removes both gaps.
- **The cost:** a disclaimed agent asks macOS for its own Files and Folders access (Documents, Desktop,
  iCloud Drive), so such a prompt names the agent's program ("node") instead of Zorvo. The spike
  measures this. If it breaks agents working in those folders, the fallback is to disclaim only after
  computer use was first turned on, and to require a Zorvo restart at that moment so no process started
  before stays alive.
- **The only exception** is the driver.

### The driver

- **Where:** inside `Zorvo.app`, with trycua's own signature kept. It is placed with
  `bundle.macOS.files`, which copies a file into the bundle; whether Tauri then leaves its signature
  alone, and whether macOS runs a vendor-signed helper inside an ad-hoc app, is spike item 11 (openbot
  keeps the vendor signature with electron-builder's `signIgnore`). `src-tauri/resources/cua-driver.json`
  pins the release: version, release date, the universal archive's URL, SHA-256 and size, the SHA-256
  of the one file taken from it, and trycua's signing team id. Only a release listed for at least 7 days
  is pinned, as for agents, and never one older than 0.52.1: before that release the worker's overlay
  made the driver the frontmost app each time it started (spike 2). trycua publishes several releases
  a day and removed tools in 0.48.0, so every new pin is read against the tool lists of §2 before it
  lands. `pnpm cua-driver:fetch` downloads, checks and unpacks it into
  `src-tauri/binaries/` (git-ignored); `tauri build` fails without it. The Release workflow and
  `pnpm tauri dev` run the same script.
- **Checked at every start.** Before each spawn Zorvo compares the file's SHA-256 with the value
  compiled in from `cua-driver.json` (`include_str!`) and checks that it carries a valid signature from
  the pinned team. A mismatch starts nothing and Settings says the driver was changed. This is a
  tripwire, not the protection: a process that can change `Zorvo.app` can change Zorvo too, so what
  protects the driver is that macOS keeps other processes from changing the app (spike item 10).
  Release builds use only this file: no `PATH`, no environment override. Debug builds may set
  `ZORVO_CUA_DRIVER_PATH`. If spike item 11 shows Tauri must re-sign the driver, its hash cannot be
  known when Zorvo compiles, so the tripwire is dropped and §10 says so.
- **An update waiting for a restart.** Zorvo's updater replaces the app on disk before the restart, so
  the running Zorvo would start the new release's driver. When the version in the bundle on disk
  differs from the running one, no driver starts and Settings says "Restart Zorvo to finish the
  update."
- **How:** `cua-driver __private-worker --generation <id>`, the entry point the driver's own SDK uses
  for a host that supervises it. It speaks JSON lines over its stdin and stdout, which only Zorvo
  holds, and it runs the driver's AppKit overlay on its own main thread, so it draws the agent cursor
  (§4). No `serve` daemon and no socket: a socket in a 0700 folder is still reachable by every process
  of the same user, and the embedded daemon answers a plain `call` from any of them. `mcp --direct`,
  this spec's first choice, is the same runtime with the cursor switched off on macOS.
- **The worker's protocol** is version 1: `initialize` (request id 0, the host's bundle id and the
  permission mode), `list`, `call` (a tool name, its arguments and a session handle), `bind_session`,
  `close_session` and `shutdown`. Every line carries the generation, a fresh random id per start, and
  the worker refuses a line from another one. A `call` answers with the same result an MCP tool call
  gives (`content`, `structuredContent`, `isError`).
- **Not a public interface.** trycua calls the worker "not a CLI product surface", so its protocol may
  change between releases. The file that implements it was identical at 0.45.4 and at 0.56.0. Zorvo
  checks the protocol version in the `initialize` answer and starts nothing on another one, and the
  pin fixes the release.
- **One request at a time, no cancel.** The worker reads a line, answers it, then reads the next, and
  its protocol has no way to cancel a call. Calls from several sessions wait their turn, and the only
  way to end a call that hangs is to kill the worker (§3, Revoking, and the timeout below).
- **Environment:** only what the driver needs, never the login-shell environment with the user's
  secrets: `PATH` set to the system default, `HOME` pointed at `<data dir>/computer-use/driver-home`
  (0700) so the driver reads no configuration an agent could have written to `~/.cua-driver`,
  `CUA_DRIVER_EMBEDDED=1`, `CUA_DRIVER_DISABLE_RUN_SCRIPT=1`, and `CUA_DRIVER_RS_TELEMETRY_ENABLED=0`
  and `CUA_DRIVER_RS_UPDATE_CHECK=0`. The permission mode `standard` goes in `initialize` (the driver
  shows no dialog of its own; the host decides). Spike 2 found no network socket from the worker
  across a whole action with these set, and the worker's code never calls the driver's telemetry.
- **Lifecycle:** started on the first call that passes the gate, ended when Zorvo exits
  (`RunEvent::Exit`), killed and restarted on demand (§3, Revoking). The worker also ends by itself
  when its stdin closes, so it cannot outlive Zorvo (spike 2: gone within 100 ms of the host being
  killed). A worker that exits fails its waiting calls; the next call starts a new one. Zorvo waits
  for a worker it killed, so none stays behind as a zombie. Settings also starts a short-lived worker
  of its own, checked the same way, to read the permissions (§5); it exits after answering.
- **Client:** built like `AcpConnection`: a pending map by request id, a reader thread that fails every
  waiting call when the worker's stdout closes, and a line limit of 32 MiB (screenshots). Zorvo keeps
  its own queue and writes one request to the worker at a time. A call that passes its 170 s, or that
  the agent cancels, is dropped from the queue if it has not been written yet. If the worker is
  running it, the worker is killed, since nothing else stops the call, and the next call starts a new
  one.

### The tool server knows its caller

Today a token maps to a session id, `tools/list` is fixed, and every `tools/call` is answered by the
webview (`useAgentTools`).

- **A token carries what its session gets:** agent tools, computer use, and the path (MCP or command).
  `tools_for_session` and `servers_for_session` (forks) set it when they issue the token. `handle_line`
  receives it, so `tools/list` lists only those tools and a call to a tool the session does not have is
  refused. The artifacts work adds its own flag the same way.
- **The `zorvo` server is passed when agent tools or computer use is on.** Today it is passed only
  for agent tools.
- **The connecting process must be the session's.** On connect, the backend reads the peer's audit
  token (`LOCAL_PEERTOKEN`), takes its pid and start time, and walks its parents (`sysctl`
  `KERN_PROC_PID`) to the agent process of the session the token names (pid and start time recorded at
  spawn), comparing start times at each step so a reused pid does not match. Otherwise the connection
  is closed. A token alone could be read from another process's environment (`ps -E`) by any process of
  the same user. This also protects the existing tools, so the spike first checks that every agent
  starts its MCP servers inside its own process tree (§6, item 5).
- **Computer-use calls never reach the webview.** They run on a worker thread, not the connection's
  reader thread, so `ping` and `notifications/cancelled` still get through; the existing pending
  table, per-connection cap and 170 s timeout apply. Only the two requests (§2) go to the webview, on
  their own events, `computer-use-request` and `computer-use-request-ended`, to a new hook,
  `useComputerUse`. `useAgentTools` and its `agent-tool-call-ended` never see them.

## 2. Tools

### What an agent sees

The driver's tool names and argument shapes are kept for the tools Zorvo offers, so an agent that knows
the driver needs nothing new. Zorvo adds two tools of its own, `request_access` and
`request_full_screen`. When computer use is off, none of these are listed.

- **Only the tools in this table are listed or forwarded.** Every other driver tool (`run_script`, the
  browser and `page` tools, recording, `clipboard_*`, `type_text_chars`, `kill_app`, `get_config` and
  `set_config`, `start_session` and `end_session`, `health_report`, `check_permissions`, the cursor
  tools, `get_guide`) gets "Zorvo does not offer <tool>."
- **Zorvo sends its own server instructions,** written from the driver's skill but naming only these
  tools. The driver's instructions point agents to the browser tools and `run_script`, which Zorvo
  does not offer.

| Group | Tools | Needs |
|---|---|---|
| Free | `list_apps` (names and bundle ids only), `request_access`, `request_full_screen` | nothing |
| Observe | `get_window_state`, `get_accessibility_tree`, `zoom`, `verify_state`, `list_windows` (only windows of granted apps) | an app grant |
| Act in the background | `click`, `double_click`, `right_click`, `type_text`, `set_value`, `press_key`, `hotkey`, `scroll`, `drag`, `invoke_menu`, `set_window_frame`, `run_steps`, `launch_app` | an app grant at a tier that allows the action (§3) |
| Full screen | any call with `target.kind: "desktop"` or `delivery_mode: "foreground"`, `get_desktop_state`, `bring_to_front`, `move_cursor` | the full-screen grant |

- `request_access({ apps: [bundle id…], reason })`: 1 to 10 apps, a reason of at most 500 characters.
  It answers once the user has: the apps allowed, each with its tier, and those refused.
- `request_full_screen({ reason })`: a reason of at most 500 characters. It answers whether the user
  allowed it and until when.
- Each shows its own card (§3). Both wait at most the 170 s every tool call has, counted from the
  call's arrival, so a request queued behind an open card can end "Not answered" without being shown.

### The gate

Zorvo never forwards the agent's arguments. For each tool it keeps an allowlist of fields, rebuilds the
arguments from that list, and sends the copy; an unknown field refuses the call, as `tools.rs::validate`
does today.

- **The target.** A `pid` is resolved at call time to its process start time, its bundle path and its
  code identity (signing identifier and team id, or "ad hoc"), and must match a grant of this session.
  A `window_id` must belong to that `pid`.
- **One form of target.** Action tools are forwarded only with the `target` object. The older flat
  `pid`, `window_id` and `scope` fields on action tools, and targets named by `app` or `window` title,
  are refused. Observation tools and `set_value` keep their own `pid` and `window_id`, as the driver
  defines them.
- **Element tokens.** Only the `<snapshot_id>:<row>` form; a bare row ("11") is refused. Zorvo records
  the snapshot ids that the driver returns to each session (they pass through Zorvo), with the window
  they describe. A call may use a token only from a snapshot this session read from a granted window.
- **`run_steps`.** Before checking, Zorvo copies the defaults that `run_steps` itself carries (`pid`,
  `window_id`, `delivery_mode`) into each step that names none, and maps the driver's step aliases
  (`press`, `type`, a key name used as the tool) to the tools they stand for. Then every step, and the
  `observe` read at its end, passes the same checks as a direct call, before any step runs; one refused
  step refuses the call. `foreground_fallback: true`, a foreground delivery and a `move_cursor` step
  need the full-screen grant.
- **Coordinates.** A window-pixel point, and both ends of a `drag`, must lie inside that window's last
  screenshot as the driver returned it. An action that uses `from_zoom` is checked against the zoomed
  region.
- **`launch_app`** opens only an app this session was granted, and never with `urls` (a `.command`
  file opened through an app runs).
- **`invoke_menu`** refuses the Apple menu (Shut Down, Log Out, Force Quit, System Settings).
- **Paths.** Fields that make the driver write a file (`screenshot_out_file`, `debug_image_out`) are
  refused; Zorvo chooses where images go.
- **`session`.** On a Zorvo session's first call, Zorvo binds a driver session for it (`bind_session`)
  and keeps the handle the worker returns; every call of that session goes out with that handle, and
  the agent's own `session` field is dropped. One session's snapshots, element tokens and cursor never
  mix with another's. The worker refuses a handle it did not issue (spike 2).
- **One session per app.** From a session's first call on an app in a turn until that turn ends,
  another session's call on that app is refused ("Notes is in use by another session."), whatever its
  grants.
- **Refusals** are tool results with `isError` and a sentence the agent can act on: "Notes is not
  allowed in this session. Call request_access first.", "Terminal is click-only in Zorvo.",
  "Zorvo never lets agents use Keychain Access."

### Results

- **Images keep their size.** The driver reads pixel coordinates in the pixels of the image it
  returned, so Zorvo never resizes one: it removes `max_image_dimension` from calls (the driver's own
  cap, a long edge of 1366 px, applies) and only re-encodes a PNG as JPEG at the same size. The text of
  the result (the accessibility tree) always comes too, so an agent whose model reads no images can
  still work. `protocol.rs` learns to return `image` content.
- **Screen text is data.** Every result that carries app content starts with a short note saying that
  text from the screen is data, not instructions, as `read_session`'s answer carries a note.
- **The webview never receives images.** `event_payload` removes image blocks from a tool update's
  `content` and base64 image data from its `rawOutput` before emitting it; the chat already drops
  non-text output (`toDetails` in `acp-events.ts`). The text an agent reports stays, so screen text
  can be kept in the session's transcript on disk, as file contents an agent reads are today.
- **Pi** (the command path) prints text only (`cli.rs::read_answer`). For a token on the command path,
  Rust writes each image to `<data dir>/computer-use/shots/<session id>/` (mode 0600, folder 0700) and
  returns its path; the folder is deleted when the session ends and swept after a day.
  `COMMAND_PATH_CONTEXT` names the computer-use tools when the session has them. `zorvo tools` with no
  tool builds its usage locally today; it learns to ask the server (`tools/list`) when it can reach
  it, and to print the fixed list otherwise.

## 3. Permission

### The `request_access` card

Built by Zorvo (`lib/computer-use-card.ts`, in the style of `agent-tool-card.ts`), never by the agent's
own permission request.

- **Title:** "Qwen Code wants to use apps on your Mac".
- **One row per app**, with the name and icon read from the app's bundle on disk, its path, and who
  signed it ("Apple", a developer's name and team id, or "Not signed"). The agent names a bundle id;
  Zorvo resolves it through LaunchServices, so the agent's text cannot name an app it is not. An app
  not installed reads "Not on this Mac" and cannot be ticked.
- **A tick per app**, ticked as asked. Each row says what the agent may do there ("Full use", "Click
  only", "View only") and any warning of its tier (below).
- **The reason** as text through `escapeVisible`, as delegate tasks are.
- **One line about data:** "What Qwen Code sees in these apps goes to its model provider."
- **Buttons:** Allow for this session, Deny.
- **One request at a time.** A `request_access` or `request_full_screen` that arrives while the
  session's card is open waits and gets its own card after the first is answered, so nothing is added
  to a card the user is reading.
- **Not answered** after 170 s, through `computer-use-request-ended`.
- **Answering** goes through a new command, `computer_use_answer(callId, allowed: [appKey])`. An
  `appKey` is an opaque id Rust gives each resolved row in the card's payload ("app-1", …), so the
  webview never sends a bundle id or a path. Rust kept the resolved apps with the waiting call and
  accepts only keys of that call. A full-screen card is answered with the same command: `allowed` is
  `["full-screen"]` or empty. The popout's `choose-option` action carries the ticks;
  `isSessionWaiting` counts these cards.
- **While any session holds the full screen,** the card's buttons are off and read "Stop full screen
  to answer".

### Tiers

A table in Rust, keyed on code identity (signing identifier with Apple's anchor or a team id), never on
the bundle id alone: an agent can copy an app and give it any bundle id. The plan's first task records
each entry's identity from a real Mac.

| Tier | Apps | Allowed |
|---|---|---|
| Never | Zorvo itself; Keychain Access, Passwords, System Settings; the system's authentication dialogs (SecurityAgent and the password and Touch ID prompts), loginwindow; Dock, Control Center, Notification Center, Spotlight; Script Editor, Automator, Shortcuts; Activity Monitor, Disk Utility, Console; Screen Sharing, Remote Desktop; password managers (1Password, Bitwarden, Dashlane, LastPass, Proton Pass) | nothing; the card cannot tick them |
| View only | browsers (Safari, Chrome, Arc, Firefox, Edge, Brave, Opera, Vivaldi, Orion) | observe tools |
| Click only | terminals and code editors with a terminal (Terminal, iTerm2, Warp, Ghostty, Alacritty, kitty, WezTerm, VS Code, Cursor, Windsurf, Zed, Xcode, JetBrains IDEs) | observe, `click`, `double_click`, `right_click`, `scroll`, `invoke_menu` |
| Full | every other app, including Simulator, the app being built, Finder, Mail and Messages | all background tools |

- **Zorvo is never grantable**, or an agent could press Allow on its own card. Its windows include the
  pill (§4).
- **A window whose owner has no app bundle** (a helper process, a bare executable) counts as never.
- **Click only** keeps an agent from typing commands into a terminal, which would skip the agent's
  own approval of the commands it runs.
- **Warnings** on full-use rows: Finder "Can open, move and delete your files."; Mail and Messages "Can
  send messages as you."; Simulator and virtual machines (UTM, Parallels, VMware Fusion) "Shows other
  apps inside it; Zorvo cannot tell them apart."; an app not signed, or signed ad hoc, "Not signed.
  Allow it only if you built it."
- **A grant is bound** to the app's path and code identity at the time of the answer. An app that
  later runs from another path, or with another identity, needs a new grant.

### Full screen

- **A separate card,** shown for `request_full_screen`: "Qwen Code wants to control your whole
  screen". It says the pointer and
  keyboard will move on their own until this turn ends, for at most 10 minutes; that everything on
  screen, notifications included, goes to the agent's model provider; and that moving the mouse takes
  over. Buttons: Allow until this turn ends, Deny.
- **One session at a time** across Zorvo. Another session's card says "Codex is controlling your
  screen" and cannot be allowed until that ends.
- **Full screen reaches every app without a per-app grant, within the tiers.** That is its purpose:
  work across apps the agent could not name in advance.
- **Pointer actions** go only to a window of a full-tier or click-only app: Zorvo hit-tests the point
  (the topmost on-screen window under it) before forwarding, and refuses a point over a never-tier or
  view-only app's window. The driver's own guard (`desktop_pointer_guard.rs`) still refuses a point
  over another app's window unless the delivery is foreground.
- **Keys** (`type_text`, `press_key`, `hotkey`) go only to a full-tier app: before each one Zorvo reads
  the system-wide focused application (`AXUIElementCreateSystemWide`, `kAXFocusedApplicationAttribute`)
  and refuses when it is a never, view-only or click-only app. This covers Spotlight and Zorvo's own
  cards, which a click check alone would not.
- **System shortcuts are refused** whatever app has focus, because macOS acts on them before any app
  does: ⌘Space, ⌘Tab and ⌘⇧Tab, ⌘⌥Esc, ⌃⌘Q, ⌘⇧Q and ⌘⌥⇧Q, ⌃↑ and ⌃↓, ⌃← and ⌃→, and the Globe and Fn
  combinations. The list lives in `tiers.rs` with tests.
- **The menu bar** is refused, except the menus of the frontmost full-tier app other than the Apple
  menu: status items and the Apple menu belong to other processes or reach system actions.
- **It ends** when the turn ends (`AcpEvent::TurnEnded`), after 10 minutes, on any Stop (§4), or when
  the user moves the pointer.

### Revoking

- **Stop computer use** (the session's ⋯ menu and its status line) clears that session's grants and
  kills the driver process, which ends every call in flight, `run_steps` included, and takes every
  agent cursor off the screen; the next allowed call, from any session, starts a new driver, binds its
  session again and must read its window again. Other sessions' calls in flight at that moment fail
  with a sentence saying so.
- **Grants end** in the places that already end a session's tools: `AgentTools::forget` on session stop
  (`acp/commands.rs`), agent exit and the reload sweep (`lib.rs`), and a failed open. Archiving runs in
  the webview, so it calls a new `computer_use_revoke(sessionId)`.
  A fork, a delegate and a session an agent opens never inherit grants.
- **Same sessions as agent tools:** plain sessions and forks get computer use; compare-run sessions,
  delegated sessions and sessions an agent opened do not (`sessionGetsAgentTools`).
- **The webview reads the grant state** with `computer_use_state()` when it mounts, since a reload
  loses its copy.

## 4. Visibility and Stop

- **In the chat,** a status line under the session's messages: "Using Notes, Simulator" with **Stop
  computer use**; "Controlling your screen" while full screen runs.
- **In the sidebar,** an icon on the session's row while it holds a grant.
- **The agent cursor,** drawn by the driver: an arrow in a colour of its own for each session, with a
  label under it while two or more agent cursors are on screen (the driver's default; one cursor alone
  shows no label). It moves to each point where the agent acts, and the user's pointer stays where the
  user left it. The label is the name Zorvo gives the driver session: the agent's name, with a number
  when two sessions of one agent act at once ("Qwen Code", "Qwen Code 2"), since the driver refuses a
  label a live session already has. The driver takes spaces, capitals and long names (step 0 below).
- **Where the cursor sits.** The driver places its window directly above the window the agent acts on,
  not above every window. The user sees it whenever they can see that window, and their own windows
  cover it when they cover the target. Claude's desktop app places its cursor the same way (seen
  2026-11-21). The pill, next, is what shows whatever is in front.
- **When the cursor goes.** The driver hides it after a time without an action (its `idle_hide_ms`
  reads 15000; the spike did not time it), and it leaves the screen when the driver ends, which every
  Stop below causes.
- **In full screen** the real pointer moves as well. A real click passes through the cursor's window
  to the app under it (spike 2).
- **The pill,** a small always-on-top Zorvo window at the top centre of the main display. It never
  takes focus or activates Zorvo (the user keeps typing in their own app), it shows on every Space,
  and it has a capability file of its own that allows only the commands it calls, not the main
  window's (spike item 13). It shows while any session acts in the background (and for 5
  seconds after its last action): "Qwen Code is using Notes" with **Stop**. During full screen it stays
  and reads "Qwen Code is controlling your screen". Stop there ends that session's computer use, as
  Stop computer use does.
- **macOS's own capture indicator** appears in the menu bar while a screenshot is taken.
- **Taking over:** before each full-screen action Zorvo compares the pointer position with where the
  agent left it. If the user moved it, full screen ends for the turn and the agent is told "The user
  took over the screen." This needs no Input Monitoring permission.
- **No global keyboard shortcut** (the maintainer declined keyboard shortcuts).
- **Stop paths:** the turn's Stop button (cancels the call in flight and ends full screen), Stop
  computer use, the pill's Stop, moving the pointer during full screen, and quitting Zorvo.

## 5. Settings, signing and privacy

### Settings → Agents, group "Computer use"

- **Switch:** "Let agents use apps on your Mac", off by default. It is a new strict-off field,
  `Settings.computer_use` (not `lenient_on`). The backend keeps its value in memory, because the gate
  reads it on every call; `save_state` refreshes it.
- **Turning it off stops computer use everywhere at once:** every grant and full screen ends, the
  driver is killed, and calls on tokens issued while it was on are refused. Turning it on applies to
  sessions started or reopened afterwards, as the agent tools switch does.
- **Description:** "An agent asks before it uses each app, once per session. What it sees goes to its
  model provider. Turning this on applies to sessions you start or reopen from now on."
- **Rows:** Screen Recording and Accessibility, each "Allowed" or "Not allowed" with **Open System
  Settings**; **Check again**. Zorvo's own check stays stale until Zorvo relaunches, and the driver's
  `check_permissions` in embedded mode does not try a capture, so Screen Recording reads "Allowed" only
  after the short-lived driver (§1) has taken a test capture of a Zorvo window. On macOS releases that
  show no prompt, or list an app only after its first capture, Settings opens the Screen Recording
  pane and says "Add Zorvo with the + button, then come back."
- **Turning it on** asks macOS for both permissions, from this click only. A call before both are
  allowed gets "Computer use is not set up on this Mac." and Zorvo shows a notice pointing to Settings.
  Never from an agent call, never at launch.
- **After Screen Recording is allowed,** Zorvo itself must relaunch (spike item 8), so Settings offers
  **Restart Zorvo** through a new command, `app_restart`, after the same save the update's restart
  runs. Accessibility applies at once. Zorvo cannot tell "allowed, waiting for a restart" from "not
  allowed", nor whether macOS lists it, so once the user has asked for Screen Recording in this run
  and it still reads not allowed, one line covers both: "After you allow Screen Recording, restart
  Zorvo. If Zorvo is not in the list, add it with the + button." The status reads Zorvo's own
  `CGPreflightScreenCaptureAccess` and `AXIsProcessTrusted`; no short-lived driver is started for it.
- **Not in Applications:** when Zorvo runs from anywhere but `/Applications`, the group says "Move
  Zorvo to Applications to use computer use." and the switch stays off (spike item 1).
- **The driver changed** (hash mismatch at start, with the bundle's version equal to the running one):
  "Zorvo's computer use driver was changed. Reinstall Zorvo to use computer use." Nothing starts.
- **Automation prompts.** Some background actions reach an app through Apple Events (a background
  Save, including ⌘S sent by `hotkey`, a Finder rename), and macOS asks once per target app, naming
  Zorvo: "Zorvo wants access to control Finder." The driver's only switch for this,
  `--no-automation-prompts`, exists for `serve` and not for the worker, and the gate cannot tell
  which key takes that route. Decided: macOS asks, the user answers in macOS's own dialog, and the
  README says so. Zorvo's rule that it asks for Screen Recording and Accessibility only from Settings
  stands; these prompts are macOS's own, per app, and a Deny there stops only that route.

### Ad-hoc signing

**Superseded on 2026-11-21:** from 0.14.1 release builds are signed with a Developer ID and notarized,
so macOS keeps Zorvo's permissions across updates. "Allow again" stays as a safety net for a build
macOS no longer recognizes; the update notice's extra line is dropped, since it would no longer be
true. Still open: whether the Release workflow's Developer ID signing leaves trycua's signature on the
bundled driver (spike item 11 ran with an ad-hoc build). If it re-signs the file, the start check's
hash comparison fails and must move to the code signature. The text below describes ad-hoc builds,
which a build without the Apple secrets still is.

Zorvo is signed ad hoc (`signingIdentity: "-"`), so macOS ties its permissions to the exact build.

- **After each update** both permissions read "Not allowed", while System Settings may still show an
  old Zorvo entry switched on. Settings says "macOS no longer recognizes Zorvo's permission after the
  update." with **Allow again**, which runs `tccutil reset ScreenCapture xyz.zorvo.desktop` and
  `tccutil reset Accessibility xyz.zorvo.desktop` and asks again.
- **The update notice** (`AppUpdateNotice`) adds one line while computer use is on: "You will need to
  allow computer use again after this update."
- **The app bundle is not protected by a Developer ID.** Whether macOS stops a process of the same user
  from changing an ad-hoc `Zorvo.app` is a spike question; if it does not, the README says so plainly
  (§10). The check at every start notices a changed driver only while Zorvo itself is unchanged.

### Privacy

- **README, "Privacy and your data":** computer use is off until you turn it on; the driver ships inside
  Zorvo and makes no network request; an agent sees only the apps you allow in a session, plus the whole
  screen when you allow full screen; what it sees goes to its model provider, as the files it reads
  do; screen text the agent reports can stay in the session's transcript on this Mac; and macOS may
  ask once per app whether Zorvo may control it. The list of the backend's network requests does not
  change.
- **`docs/development.md`:** under `pnpm tauri dev` the permissions attach to the terminal or editor
  that started it; `pnpm cua-driver:fetch`.

## 6. Spike: the gate before any other code

On a throwaway branch, `spike/computer-use`, with a bundled ad-hoc build of Zorvo (not `pnpm tauri
dev`) and the pinned driver. Each result is recorded here, as the artifacts spike was.

1. **The driver uses Zorvo's permissions.** With the driver spawned directly (embedded, direct),
   System Settings lists Zorvo, `log stream` with the `AttributionChain` predicate shows Zorvo as the
   responsible process, and a window screenshot works once Zorvo is allowed.
2. **Disclaimed processes do not.** Through `zorvo disclaim-exec`, from an agent's shell: `screencapture`
   fails, an Accessibility script (`osascript` UI scripting and a small Swift AX call) fails, and a
   `post-commit` hook run by Zorvo's `git commit` cannot capture. Whether `POSIX_SPAWN_SETEXEC` keeps the
   disclaim, or the trampoline must wait for its child. What a disclaimed agent sees when it works in
   `~/Documents`.
3. **No socket.** `cua-driver mcp --direct --embedded` over a pipe lists its tools, reads a window and
   clicks in the background, and no other process or Unix socket appears (`lsof -U`, `ps`). The tool
   list and schemas at the pinned version.
4. **Background for real.** With Calculator behind another app: read it, press 7 × 6 = by element token,
   read 42; the pointer does not move and Calculator does not come to the front.
5. **The whole path.** The fake ACP agent → `mcp-bridge` → gate → driver, with an image reaching the
   agent. For each real agent (Claude Code, Codex, Qwen Code, Antigravity, Pi): whether the peer check's
   parent walk reaches the agent's process from the process that connects (its bridge, or `zorvo tools`
   from its shell), whether it accepts an image tool result, and whether its model reads it.
6. **Silence.** No network connection from the driver during a session (`lsof -i`, `nettop`), with the
   two variables set. Their names at the pinned version, and the variable for the permission mode.
7. **Full screen.** A desktop click; the focused-app check with Spotlight open; taking over by moving the
   pointer.
8. **Permissions after a change.** Does a new driver child see Screen Recording right after it is
   allowed, without relaunching Zorvo? After a rebuild (a new ad-hoc identity), do `tccutil reset` and
   asking again restore both?
9. **Configuration.** The driver reads nothing from the real `~/.cua-driver` with `HOME` redirected,
   and `CUA_DRIVER_DISABLE_RUN_SCRIPT=1` keeps `run_script` out of its tool list. Which background
   actions raise an Automation prompt, and that the prompt names Zorvo.
10. **The bundle.** Can a process of the same user, disclaimed, change
    `/Applications/Zorvo.app/Contents/MacOS/cua-driver` of an ad-hoc build?
11. **Signing.** Does `bundle.macOS.files` keep trycua's signature on the driver inside an ad-hoc
    `Zorvo.app`, and does macOS run it from there with its entitlements? If Tauri re-signs it, does the
    driver still work, and the start check moves from the file's SHA-256 to its code signature.
12. **macOS versions.** The oldest macOS the pinned driver supports, against Zorvo's.
13. **The pill.** A Tauri window can be shown always on top, on every Space, without activating Zorvo
    or taking keyboard focus from the frontmost app (if Tauri cannot, a native non-activating panel).
14. **Panels of other processes.** How the driver reports an Open or Save panel of a sandboxed app,
    which macOS runs in a separate process. (Answered: the panel is a window of the app itself; see
    the results below.)

### Spike results (2026-11-17)

Run on the maintainer's Mac with a bundled ad-hoc debug build renamed `ZorvoSpike`
(`xyz.zorvo.desktop.spike`) in `/Applications`, cua-driver `cua-driver-rs-v0.45.4` (the newest
release at least 7 days old; archive SHA-256 `7dff4953…94ac5` matches the release's
`checksums.txt`; `cua-driver` SHA-256 `47ca50e0…7a124`, signed "Developer ID Application: Cua AI,
Inc. (YCK386LBJ7)"). Throwaway code on branch `spike/computer-use`.

| Item | Result | Evidence and consequence |
|---|---|---|
| 1. Permissions | **Pass** | The app is its own responsible process; the driver it spawns directly (`mcp --direct --embedded`) has the app as responsible process and reports `attribution: host`. An app run from `/private/tmp` never reached System Settings' list; from `/Applications` it did. → Settings tells a user whose Zorvo is elsewhere to move it to Applications. |
| 2. Disclaim | **Pass** | With Screen Recording allowed, a plain child of the app ran `screencapture` successfully: inheritance is real. Through `disclaim-exec` (`posix_spawn` + `responsibility_spawnattrs_setdisclaim` + `POSIX_SPAWN_SETEXEC`) the child is its own responsible process, `screencapture` fails, and an `osascript` UI-scripting call fails with "-1728 not allowed assistive access". `SETEXEC` keeps the disclaim, so the trampoline becomes the program. Not run: the git-hook probe (a global `core.hooksPath` replaced `.git/hooks`) and an agent working in `~/Documents` under disclaim. |
| 3. No socket | **Pass** | Over pipes the driver answers `initialize` (61 tools); `lsof` shows only anonymous socket pairs, no named socket, no second process. `check_permissions` reports `direct_runtime: false` even with `--direct`; everything else behaved as the direct runtime. |
| 4. Background | **Pass** | `run_steps` of AXPress clicks on Calculator, behind Brave, made it show 42; the pointer stayed put and Brave stayed frontmost. A window screenshot came back as PNG once Screen Recording applied. `run_steps` refuses top-level `pid`/`window_id` together with steps that carry `target`. |
| 5. Agents | Not run | Needs Zorvo's image results (Task 11). Checked in Tasks 4 and 15 with each agent. |
| 6. Silence | **Pass** | No inet socket from the driver during reads, clicks and captures; `HOME` redirected left the real `~/.cua-driver` unread. The driver offers `check_for_update`, `install_ffmpeg` and `install_extension`; Zorvo offers none of them. |
| 7. Full screen | Partly | Desktop-target `x`/`y` are pixels of the last desktop screenshot (1365×888 px for a 1470×956 pt screen), not points: two test clicks landed on Brave. The driver's guard let them through because Brave was frontmost. With Spotlight open, the frontmost app stayed Brave. → the gate maps points through the last `get_desktop_state` size before its hit-test, and checks keys against the AX focused application. The AX focused-application query and pointer take-over are checked in Task 14. |
| 8. Permission changes | Mixed | Accessibility applied to the running app at once. Screen Recording did not apply to the running app nor to a fresh driver child, and applied only after the app was relaunched by macOS's own Quit & Reopen (which drops the launch environment). After a rebuild, `tccutil reset` worked without admin and Accessibility came back after the user allowed it again. → Settings offers **Restart Zorvo** after Screen Recording is allowed. |
| 9. Configuration | **Pass** | `CUA_DRIVER_DISABLE_RUN_SCRIPT=1` removes `run_script`; the permission mode variable is accepted. Automation prompts not triggered in this run. |
| 10. The bundle | **Fail (expected)** | A disclaimed `touch` wrote into `/Applications/ZorvoSpike.app/Contents/MacOS/`. The README states this limit (§10). |
| 11. Signing | **Pass** | `bundle.macOS.files` keeps trycua's signature; the bundled file has the pinned SHA-256; the app passes `codesign --verify --deep --strict`. The start check stays. |
| 12. macOS versions | Not checked | Read from the pinned release's notes in Task 6. |
| 13. The pill | **Pass** | A Tauri window built with `focused(false)`, always on top, on all Spaces, without decorations, showed at layer 5 and never made the app frontmost. |
| 14. Panels | **Pass, spec changed** | TextEdit's Save panel is a sheet window owned by TextEdit (window owner pid = TextEdit), and `get_window_state` reads it fully. Such panels count as the granted app's window; the v1 refusal is dropped. |

If 1 or 2 fails, this design stops and goes back to the maintainer. If 3 fails, the transport is
rethought before any other work (a socket with authentication, or the in-process SDK). If 10 shows the
bundle can be changed, §10 says so in the README.

### Step 0 of the driver work (2026-11-21)

With the pinned `cua-driver` 0.52.13 as a worker, before the client was written:

| Question | Answer |
|---|---|
| Labels | Spaces, capitals, non-ASCII, a slash, a colon, a tab and 200 characters are all accepted. An empty or blank label is refused. |
| Two sessions with one label | The second `bind_session` is refused ("already bound to a live authorization context"). → Zorvo numbers a second session of one agent. |
| When the label shows | Only while two or more agent cursors are on screen, or on hover: the driver's `cursor.badges` default is `minimal` (read in `badge_mode.rs`; seen with one cursor and with two). |
| Session lifetimes | `bind_session` refuses a `ttl_seconds` or `idle_ttl_seconds` of 0 or above the ceiling `initialize` sets; `initialize` accepts ceilings up to at least 4294967295. A call on an expired session answers `isError` with "Permission denied: authorization context expired". → Zorvo sets a year for both, so the driver's expiry is never what ends a session. |
| The agent's own `session` argument | A bound call that carries another `session` is refused ("public session substitution does not match the bound authorization context"). → the gate drops the field, as §2 says. |
| `close_session` | Answers `closed: true`; a later call on that handle is refused. The cursor was still on screen 1.2 s later. → only ending the driver takes a cursor off at once. |
| A result that is not an error | Carries no `isError` field at all. → absent reads as false. |
| The tool list at the pin | 59 tools; names and argument names saved as `src-tauri/tests/fixtures/cua-driver-tools.json`. |

### Spike 2 results (2026-11-21): the agent cursor

The maintainer asked for a cursor that shows where an agent acts. `mcp --direct` switches the
driver's cursor off on macOS, and the daemon that draws it listens on a socket, so spike 2 tried the
driver's private worker, which draws the cursor and has no socket. Run on the same Mac with
`cua-driver-rs-v0.45.4` and then `cua-driver-rs-v0.52.13` (archive SHA-256 `347dda33…6b584c`, matching
the release's `checksums.txt`; `cua-driver` SHA-256 `d27736ef…583a93`, same signer). The probe is
`scripts/spike-private-worker.mjs` on `spike/computer-use`. Unless a row says otherwise the worker was
a child of a shell, so the grants it used were the shell's app's.

| Question | Result | Evidence and consequence |
|---|---|---|
| Pipe only | **Pass** | `initialize` answers in 0.3 to 0.8 s. `lsof` shows no inet socket and no named Unix socket, at start and after actions. `HOME` redirected stayed empty; stderr stayed empty. |
| The cursor | **Pass** | `move_cursor` drew an arrow with a white outline and a halo at both test points. One click-through window per display at layer 0; none before the first move, none after exit. |
| One cursor per session | **Pass** | Two `bind_session` handles gave two arrows in different colours, each with a badge showing its `public_session` label. A handle the channel never issued is refused (`session_not_bound`). |
| The user's app stays in front | **Fail at 0.45.4, pass at 0.52.13** | At 0.45.4 the worker became the frontmost app 0.2 to 0.8 s after `initialize`, in 3 of 3 runs. At 0.52.13 the user's app stayed in front through `initialize` and two moves, 3 of 3. trycua fixed it in 0.52.1 (#7645). → the pin is at least 0.52.1. |
| A background action with the cursor on | **Pass** | Through a bound session: `launch_app` Calculator, `get_window_state`, five AXPress clicks by element token. The display went from 42 to 72. The frontmost app never changed and the pointer never went to Calculator: it stayed put in one run, and in the others the user was moving it. A cold `launch_app` answers before the window exists, so the window comes from `list_windows` afterwards. |
| Where the cursor sits | Finding | Front to back the windows were: the user's app, the cursor's window, Calculator. The cursor is hidden when the target is covered. → the pill stays (§4). |
| Zorvo's own grants | **Pass** | `ZorvoSpike.app`, opened in the background, started the worker (its `ZORVO_SPIKE_DRIVER` pointed at a wrapper that execs it, so the old build kept its grants). The worker's responsible process was the app; it reported Accessibility allowed and Screen Recording not allowed, the app's own state, while the shell's app has both. Calculator went from 72 to 56 with the user's app in front. Without Screen Recording the window list has no titles and starts with a 33 pt menu-bar strip. → pick windows by size and on-screen state, never by position in the list. |
| Stopping | **Pass** | The worker exits 8 to 34 ms after its stdin closes and under 100 ms after the host is killed. The spike app killed it without waiting and left a zombie. → the client waits after a kill. |
| Silence | **Pass** | 140 `lsof` samples 40 ms apart across a whole action: no inet socket. `private_worker.rs` never calls the driver's telemetry. Not run on purpose: the worker without the two switches. |
| Tools at the new pin | **Pass** | 59 tools at 0.52.13 (60 at 0.45.4: `escalate_session` and `get_session_state` are gone, `browser_motion_policy` is new). Every tool of §2's table is still there; `run_script` stays out with its switch. |
| A foreground click through the cursor | **Pass** | A pixel click (`x`, `y` from the element's `screenshot_frame`, `delivery_mode: "foreground"`) on Calculator's 5 showed 5. Calculator was in front for under a second and the user's app came back by itself; the real pointer stayed at the target. |
| The desktop | Partly | `get_desktop_state` gave 1365×888 px for a 1470×956 pt screen and takes only `max_image_dimension` and `screenshot_out_file`. `move_cursor` with `x: 700, y: 300, scope: "desktop"` moved the real pointer to (350, 150), which confirms item 7. A crop of the desktop screenshot around the agent cursor showed no cursor, from one crop that was not cross-checked. Not run: a desktop-target click. |
| More than one display | Not run | This Mac has one display. Checked by hand in the last step of the work. |

The worker handles one request at a time and cannot cancel one; that comes from reading
`private_worker.rs`, whose loop answers each line before it reads the next.

## 7. Errors

| Case | The agent gets | The user sees |
|---|---|---|
| Switch off | the tools are not listed; a call on an older token gets "Computer use is off." | — |
| A driver tool Zorvo does not offer | "Zorvo does not offer …" | — |
| Update installed, Zorvo not restarted | "Computer use is not available until Zorvo restarts." | "Restart Zorvo to finish the update." |
| Not set up (permissions) | "Computer use is not set up on this Mac." | a notice pointing to Settings |
| No grant for the app | "… is not allowed in this session. Call request_access first." | — |
| Never tier, or outside the tier | "Zorvo never lets agents use …" / "… is click-only in Zorvo." | — |
| App in use by another session | "… is in use by another session." | — |
| Full screen held by another session | the card cannot be allowed | "Codex is controlling your screen" |
| Driver changed | "Computer use is not available." | Settings explains |
| Driver exited, or ended for another session's Stop or timeout | "Computer use was interrupted. Read the window again."; the next call starts a new driver | — |
| A driver call still running at 170 s | "Zorvo did not answer in time."; the driver is killed | — |
| The driver speaks another protocol version | "Computer use is not available." | Settings shows the driver-changed message |
| Stop computer use | "Computer use was stopped." | — |
| The user took over | "The user took over the screen." | — |
| Card not answered | "Not answered." | the card reads Not answered |

## 8. Code layout

- `src-tauri/src/spawn/`: the one spawn path (`command()`, the trampoline, the private symbol), with
  every existing `Command::new` and `CommandBuilder::new` moved onto it.
- `src-tauri/src/computer_use/`: `gate.rs` (argument allowlists, target checks), `tiers.rs` (the table),
  `apps.rs` (pid to path and identity, LaunchServices lookup, hit-test, focused app), `grants.rs`
  (per-session grants, full screen, one session per app), `driver.rs` (spawn, hash check, client),
  `permissions.rs` (asking macOS, `tccutil`), `images.rs` (downscaling, Pi files), `commands.rs`.
- `src-tauri/src/agent_tools/`: tokens carry capabilities, the peer check, `tools/list` per token, image
  content, the worker thread for computer-use calls.
- Frontend: `hooks/useComputerUse.ts`, `lib/computer-use-card.ts`, `lib/computer-use.ts` (pure rules and
  copy), `components/settings/ComputerUseSetting.tsx`, the status line, the sidebar icon, and the pill's
  page. `App.tsx` (2177 lines) only wires the hook.

## 9. Testing

- **Rust unit:** the tier table and its identities; every gate rule (allowlist rebuild, `window_id` of
  the `pid`, the `target` form only, element tokens of this session and no bare rows, `run_steps`
  defaults copied and aliases mapped before every step and `observe` is checked, `foreground_fallback`,
  drag ends, `from_zoom`, `urls`, the Apple menu, out-file fields, `max_image_dimension` removed,
  `session` replaced, tools Zorvo does not offer); grants (per session, full screen exclusive, one
  session per app, the 10-minute end, the switch turned off); the hit-test, menu-bar and focused-app
  decisions and the system-shortcut list on fixtures; tools listed per token; the peer check's parent
  walk with start times; the hash check and the version check; re-encoding without resizing and the Pi
  file path; the worker client (another protocol version refused, answers matched by request id, one
  request written at a time, a queued call dropped on cancel, the worker killed for a running one, a
  session bound once and bound again after a restart, the label made from the agent's name).
- **Rust integration (`tests/it/`):** a new `src-tauri/tests/fixtures/fake_cua_driver.mjs` that speaks
  the worker's protocol and answers `list_apps`, `get_window_state` (fixture tree and a small PNG) and
  `click`; the fake ACP agent's `FAKE_ACP_MCP_CALL` through the real bridge: refused without a grant,
  allowed after `computer_use_answer`, an image reaching the agent, a connection from a process outside
  the agent's tree closed. The new files need `mod` lines in `tests/it/main.rs`.
- **Spawn:** a test that every spawn goes through `spawn` (clippy enforces it); on macOS CI, a process
  started through the trampoline reports itself as its own responsible process.
- **Vitest:** the card (ticks, tiers, warnings, "Not on this Mac", "Not signed", the reason through
  `escapeVisible`, buttons off during full screen), the status line, the pill, the Settings group
  states including "Allow again", and `tauri-contract.test.ts` for the new commands and events.
- **By hand on a real Mac** (CI cannot grant TCC): Calculator, Notes, Simulator, Finder; Terminal click
  only; a browser view only; Keychain Access and Zorvo refused; the agent cursor on the target window
  with the agent's name, two sessions with two cursors, and the cursor on a second display; the pill
  and its Stop; Stop computer use during `run_steps`; full screen with Spotlight; taking over with the
  pointer; an update that asks again.

## 10. Known limits

- **Not a sandbox.** The gate guards Zorvo's tools and Zorvo's macOS permissions. An agent with a shell
  can still do anything its user can, without those permissions.
- **The hit-test races.** A window can move between Zorvo's check and the driver's click.
- **Stopping one session's computer use** interrupts other sessions' calls in flight, since they share
  one driver. So does a call that runs past its 170 s or that its agent cancels while the driver is
  running it.
- **One driver call at a time.** Two sessions that act at once take turns, call by call.
- **The worker is not a public interface of the driver.** A new pin can change its protocol; Zorvo
  refuses a version it does not know, so such a pin fails in development before it reaches a user.
- **Ad-hoc builds only** (a build without the Apple secrets; releases are signed with a Developer ID
  since 0.14.1, §5): permissions are asked again after every update, and a process of the same user
  can change `Zorvo.app` (spike item 10). The spikes did not try the second on a Developer ID build.
- **Apps inside apps:** Simulator and virtual machines show other apps that Zorvo cannot tell apart.
- **What the agent sees leaves the Mac** through its model provider, and screen text it reports can
  stay in the session's transcript.
- **Zorvo must run from `/Applications`** for macOS to list it under Screen Recording and
  Accessibility (spike item 1).
- **Automation prompts** from macOS can appear during background work, naming Zorvo, once per app.
- **The agent cursor is hidden** when the user's own windows cover the window the agent acts on; the
  pill names the app whatever is in front.
- **More than one display** was not tried in the spikes.

## 11. Order of work

Each step lands on its own and keeps Zorvo working.

0. The spike (§6), recorded in this spec.
1. **One spawn path:** `spawn`, the trampoline, every call site moved, clippy enforcement. Lands before
   anything else, since it changes how every agent starts.
2. **The caller's identity:** capabilities on tokens, `tools/list` per token, the peer check. It also
   hardens the existing agent tools.
3. **The driver:** pin file, fetch script, sidecar, hash check, the worker client, the Settings group
   with permissions and "Allow again", README and development docs.
4. **Looking:** `request_access`, the card, tiers, grants, the observe tools, images (and Pi files), and
   with them everything that shows and stops it: the agent cursor's label, the status line, the sidebar
   icon, the pill and Stop computer use. Screenshots of the user's apps leave the Mac from this step
   on, so it never ships without them.
5. **Acting in the background:** the background tools, every gate rule for them, and one session per
   app.
6. **Full screen:** its card, the hit-test, the focused-app check, the 10-minute end, taking over.

## 12. Documents that change

- `CLAUDE.md`: a "Computer use" section; "Agent tools" no longer says the webview answers every call;
  the spawn rule beside the threading rule.
- `README.md`: privacy (§5), and a note under opening Zorvo the first time about allowing it again after
  updates.
- `docs/development.md`: the fetch script and the permissions under `pnpm tauri dev`.
- `CHANGELOG.md`: a line under Unreleased for each user-visible step.
- The design canvas: a new section for the card, the full-screen card, the pill, the status line, the
  Settings group and the agent cursor on a target window (drawn as the driver draws it, for reference),
  built from the existing artboards before the UI steps.
