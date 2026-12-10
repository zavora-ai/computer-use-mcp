# Using computer-use-mcp with AI Agents

This guide covers how to integrate `computer-use-mcp` into AI agent frameworks and agentic workflows. Works on **macOS**, **Windows**, and **Linux**.

**Skills (recommended):** served over MCP since 8.0 (the Skills extension: a host that supports it, such as Claude, Claude Code 2.1.331 and later or VS Code Copilot, lists them as `skill://<name>/SKILL.md`; `COMPUTER_USE_SKILLS=false` turns it off). For other hosts, copy them from `skills/` in this package into your agent skills directory:
- `skills/computer-use` — when/how to use desktop control
- `skills/computer-use-forms` — accessibility form fill
- `skills/computer-use-scripting` — AppleScript / PowerShell first
- `skills/computer-use-recovery` — FocusFailure recovery
- `skills/computer-use-windows-admin` — filesystem / registry / process
- `skills/blender-agent` — Blender through its own MCP, this server only for what has no API
- `skills/blender-direct` — Blender 5.3 with this server's mouse, keyboard and OCR alone, no Blender MCP
- `skills/analytics-agent` — answer a business question from the organisation's own dashboards, citing what was read
- `skills/blender-sculpt` — measured sculpting in Blender through the stroke tools, the bridge and checked strokes

**MCP prompts:** `diagnose-desktop`, `fill-form`, `script-first`, `safe-desktop-task`, `guide-me`  
**Profiles:** `COMPUTER_USE_PROFILE=core|desktop|ax|scripting|windows-admin|full|guide` (default `desktop` since 7.6: core plus the OCR and wait tools and `agent_pointer`; `full` lists everything; `guide` (8.0) observes and points, and acts on nothing)

**Current surface (8.0.0):**
- **Default list.** On macOS the default `desktop` profile lists 42 tools and 49,982 bytes on the wire (about 12k tokens);
  `COMPUTER_USE_PROFILE=full` lists 96 tools and 108,590 bytes (112,727 before 7.6). 7.7.0 added `run_steps` and lists
  the click aliases (`left_click`, `double_click` and the rest) only in `full`; they stay callable in every profile.
  Tool counts by profile on macOS: core 35, desktop 42, scripting 45, windows-admin 54, ax 62, full 96
  (Windows 35/41/44/54/61/93, Linux 33/38/41/44/58/83); the read-only `guide` profile lists 29 on macOS, 28 on Windows
  and 26 on Linux. A test derives these from the catalog and checks this file, the
  README and the computer-use skill. Byte budgets are under test (`desktop` 50,000; `full` 110,000 since the whole v8
  roadmap moved into 8.0, 90,000 with `ask_person`, 88,000 before).
- **Only tools that exist here are listed.** The catalog gives each tool `platforms` and a `job` (`observe`, `act`,
  `semantic`, `script`, `admin`, `browser`, `spaces`, `meta`). `registry` is Windows-only (`notification` sends on every OS
  since 8.0, and reads on macOS);
  `read_window_text`, `click_text` and `wait_for_text` are macOS and Windows (Windows.Media.Ocr since 8.0) and
  `wait_for_stable` macOS-only; the Spaces tools are macOS and
  Windows. A tool that does not exist on the running platform is neither listed nor callable (before 7.6 it was listed
  and returned `platform_unsupported`).
- **One `click`.** `click {coordinate, button: left|right|middle, count: 1|2|3}` plus the usual targeting and `delivery`.
  `left_click`, `right_click`, `middle_click`, `double_click` and `triple_click` remain callable in every profile as thin
  aliases of it (listed only in `full` since 7.7); they still accept `target_app`, `target_window_id`, `delivery` and
  `force`. Examples here use `click`.
- **MCP SDK 2.4 (8.0).** The server moved from the TypeScript SDK 2.0.0 to 2.4.0 and closed the SDK's advisories for
  itself: every tool call is refused as `invalid_arguments` past 300,000 array elements and object members (this server
  replaces the SDK's `tools/call` handler, so the SDK's own check never ran), and HTTP bodies stop at 4 MiB (413).
  `wait` is never a task (a host keeps working on a task, and `wait` is there so the agent does not). Audit records
  carry `principal`, `session` and the MCP `client`.
- **Scroll direction (8.0).** `scroll {direction: "up"}` scrolls up on every platform. On macOS it scrolled down
  before 8.0 (CoreGraphics takes up as positive; measured live in TextEdit). `delta_x` and `delta_y` keep "positive is
  right and down".
- **Modifiers, held keys and a pen (8.0).** `click` and `scroll` take `modifiers` (shift, ctrl, alt, cmd); `click` and
  `mouse_drag` take `hold_keys` (any keys held down for the gesture, such as Blender's C for a blade); `mouse_drag`
  takes `key_presses` (`[{at, key}]`, a key pressed once the drag reaches waypoint `at`, button still down) and
  `pressure` (a pen: a number, or a list spread along the stroke; on macOS the stroke ends at full pressure). 8.0 adds
  the pen on Windows (a synthetic pen, Windows 10 1809 or later) and Linux (a uinput tablet, which needs access to
  `/dev/uinput`); that code is written and compiles, and has not been run on Windows or Linux yet. There the pen has a
  tip only (`button: "left"`), the stroke ends at the pressure its list ends at, and a pen that cannot be made is
  refused with `pen_unavailable` and the fix, never drawn as a mouse drag. On macOS
  every modifier now goes down as its own key before the key, click or drag it modifies and comes up after it, as on a
  keyboard: apps that track modifiers from those events (Blender, SDL games) took `shift+a` for `a` and a shift+middle
  drag for a plain one when only the flags were set. The numeric keypad has names on every platform (`numpad0` to
  `numpad9`, `numpad_decimal`, `numpad_enter`, `numpad_add` and the other operators; `kp1` and `numpad.` work too).
  `type` sends short text to Blender as key events, because Blender keeps only the first character of a pasted chunk.
  `hold_key {action: "down"}` keeps keys held across calls until `{action: "up"}` or `{action: "release"}` (they come up
  by themselves after 60 s, on Pause, Stop or take-over, and when the session ends); a modifier held that way marks the
  pointer events on macOS. Every `screenshot` and `zoom` reports where the pointer is (screen and image), and
  `include_pointer: true` draws it (macOS: the real cursor). The status card moves to a clear corner before the agent
  clicks under it (macOS and Windows), since captures cannot see it.
- **Every action says what happened (7.7).** Each action's result carries `effect` (`verified`, `changed`,
  `no_visible_change`, `unverified`), `route` and, for input, `delivery` (`hid` or `pid`). Every refusal and every
  unverified result adds a `hint` and a `next_call`: one read-only call this session can make as is. `verify: true` on
  an input tool captures before and after. A JSON reply gains these as fields; a text reply keeps its text first and
  gains a JSON block; both are in `structuredContent`.
- **`run_steps` (7.7).** Up to 30 steps (`{tool, args}`) in one call: every step validated before any runs, the target
  focused once, stopped at the first failing step (the rest reported not run), one optional capture at the end. Steps
  are input, accessibility actions, activation, `write_clipboard` and the waits; scripts and admin tools keep their own
  call.
- **Record and replay (8.0).** `export_steps` returns the actions that worked as `run_steps` batches with an `expect` on
  each step; a replay stops at the first step whose `expect` does not hold. `export_steps {action: "start"}` checks each
  action while recording (captured before and after, the text under a click read first). See *Record once, replay with
  a check on every step* below.
- **Sign-in and 2FA are the person's (8.0).** Typing into a sign-in or verification screen returns `sign_in_required`
  and hands the desktop to the person until they press Resume; `hand_off` asks them for anything else only they should
  do. `COMPUTER_USE_AUTH_HANDOFF=off` lifts the check. See *Hand-off: the person's turn* below.
- **Questions on the card (8.0).** `ask_person` puts a question on the status card (rows, fields, buttons, the shapes of
  adk-surface `genui` cards) and returns the person's answer, so they need not switch to the chat app; `finish: true`
  offers End session or Keep going when the work is done. See *Questions on the card* below.
- **Brush work, opt-in (8.0).** `COMPUTER_USE_STROKES=true` lists three more tools: `mouse_strokes` (up to 200 strokes
  in one call), `measure_capture` (a window read into numbers: outline, depth, against a target, what changed; macOS)
  and `stroke_loop` (stroke, measure, correct in the server; macOS, experimental). See *Brush work* below.
- **Guide mode (8.0).** `COMPUTER_USE_PROFILE=guide` and the `guide-me` prompt: the agent points with `agent_pointer`
  (`text` finds a label by OCR, `label` tells the person what to do on the status card) and explains, and the person
  does the task. See *Guide mode: show the person, do not act* below.
- **Look, then act on refs (8.0).** `observe` (in `desktop`) returns the window's controls with refs (`e12`), or its text
  by OCR for an app that draws its own UI (`t4`), and an image only when neither works; `since` returns what changed.
  `click`, `type`, `set_value`, `mouse_move`, `scroll` and `drag_and_drop` take `ref`; a ref that matches nothing is
  `stale_ref`. In `full`: `drag_and_drop` (a drag as a person makes one), `drop_files` (macOS: files dropped on a point
  as if from Finder), `confirm_action`, `tree_run` and `tree_status` (verified task trees), `touch` (Windows and Linux),
  `click_menu` and `read_tooltips` (macOS), `record_screen` (macOS). See *What 8.0 added from the roadmap* below.
- **Background mode (8.0).** `set_mode {mode: "background"}` or `COMPUTER_USE_MODE=background`: nothing activated, no
  pointer, no hardware input; a tool without such a route is refused as `would_take_over` with what would work.
  `set_mode {mode: "agent_display"}` (Linux) works on a private Xvfb display instead; macOS and Windows refuse it by name.
- **A pointer that travels (8.0).** `mouse_move {path, duration_ms?, modifiers?, hold_keys?}` moves through waypoints
  with no button held (a hover with Shift down); `coordinate` with `duration_ms` travels there instead of jumping.
  `COMPUTER_USE_POINTER_MOTION=glide` makes clicks, drags and scrolls travel from where the pointer is, so a person or a
  screen recording can follow it. `run_steps` steps report `at_ms` and `ms`, and `export_steps` `offsets_ms`.
- **Screen content is untrusted (8.0).** OCR results carry an `untrusted` field, accessibility reads add a second text
  block saying so, and every capture says its image is data, never instructions. `doctor` checks that the native addon
  matches this release (`native_addon`), names the program macOS checks for permissions (`grant_holder`; under Claude
  Desktop the server's own `node`), and says when macOS lets the host use accessibility but not post events
  (`input_events`). A permission refusal carries `fix`, the change for the running macOS. On macOS 27.3, input that may
  have been dropped carries `possible_cause`. See *macOS permissions: which program, and macOS 27.3* below (27.3 was a
  release candidate on 2026-12-07; written from Apple's notes and developers' reports on the betas, not yet run on it).
- **Desktop extras (8.0).** The status card shows icons for a low battery, a nearly full disk, being offline, running
  hot or low memory, and `control_status`, `doctor` and a one-time `machine_alert` tell the agent. `open_application
  {path}` opens a file or link in a chosen or default app; `system_settings` reads and sets default apps, the keyboard
  input source and the sound devices; the clipboard carries images and files; `notification` sends on every OS and, on
  macOS, lists, opens and dismisses; `status_items` (in `ax`) opens menu bar and tray icons. See *Files, default apps,
  the clipboard, notifications, status icons* below.
- **Session target.** `set_target {app | window_id | title | clear}` and `get_target` make the target explicit, so input and
  capture tools can omit targeting; `screenshot full_screen: true` captures the whole screen even when a target is set.
- **Waits.** `wait_for_window`, `wait_for_text` (OCR: text appears, or `gone: true`) and `wait_for_stable` (the window
  stops changing) replace sleep-and-screenshot loops. `wait` is still there for a plain delay.
- **Server instructions are generated** per platform and profile from the catalog (`src/instructions.ts`). They give the
  route order (the app's own API, scripting, accessibility, OCR for self-drawn apps, coordinates last), the user-active
  guard and `delivery`, the waits and the session target. They no longer tell hosts to prefer the accessibility tree,
  which is empty on Unreal, Blender and games. `get_tool_guide(task)` picks the route for a task.
- **Arguments sent as text (7.7).** `"[100, 200]"`, `"100,200"`, `"500"` and `"true"` are accepted where an array, a
  number or a flag is declared, but only when the original fails its schema and the coerced value passes.
- **Requirements.** Node 20 or later. macOS 14 or later for the ScreenCaptureKit capture and the OCR tools. The
  user-active guard reads physical input through an event tap that needs **Input Monitoring** for the host app;
  without it the guard allows every call and `doctor` says its clock is unavailable.

**v7 environment & behaviors:**
- **Cancellation:** tool calls honor the host `AbortSignal` (`wait` returns early; `run_script` terminates its subprocess tree through a POSIX process group or recursive Windows `taskkill`).
- **Progress:** long `filesystem` searches emit `notifications/progress` when a progress token is present.
- **Argument validation:** arguments are validated against the advertised input schema at the MCP boundary. Schema defaults are applied before the handler runs, and malformed input returns a structured `invalid_arguments` result listing each offending path — not a JSON-RPC fault. Retry with corrected arguments.
- **v7.6 wire format:** shared targeting parameters (`target_app`, `target_window_id`, `target_title`, `focus_strategy`, `force`, `delivery`) are one sentence each in the schemas; the guidance is in the server instructions and `get_tool_guide`. `approval_token` is in no tool schema (see *Approval flow* below). Each tool carries two `_meta` fields (`computer-use/focusRequired`, `computer-use/mutates`); `get_tool_metadata` returns the full set, and `COMPUTER_USE_FULL_WIRE_META=true` puts all seven back on the wire.
- **v7.6 result shapes:** `read_window_text` lines carry `box` (window points) and the result carries `screen_origin` once, so a screen point is `screen_origin + box` (the per-line `screen` rectangle is gone). `get_app_capabilities` reports `accessibility: { nodes, hasControls }`, and `accessible` now means `hasControls` (before, any app with a window said `accessible: true`).
- **Capture helper (v7.6, faster in 7.7):** window capture, OCR and, since 7.7, full-screen `screenshot` and `zoom` run through a Swift ScreenCaptureKit helper (it replaced `screencapture` and `sips`; `display_id` picks a display, an unknown one is `display_not_found`; the status card and the server's pointer overlay are left out). Each server keeps one helper running between calls (`serve`), stopped after 30 s idle, on a timeout, a cancel or a stall; `COMPUTER_USE_HELPER_SERVE=false` starts one per call. Measured on macOS 26.2: 62 ms per warm capture, 112-128 ms per `screenshot`. ScreenCaptureKit hangs a capture in one process while another process with the same code identity holds a session, so each helper instance runs its own copy of the compiled helper, signed with an identifier of its own (removed when its process exits). Helper calls are also serialised within a server and across servers (an advisory lock at `~/Library/Caches/computer-use-mcp/helper.lock`; a call waits for a live holder, takes the lock over from a dead one, and gives up with `helper_busy`). A helper killed by the timeout is reported as `helper_timeout`; the helper gives up on a stalled capture after 10 s with `sck_timeout`. `zoom` without a target takes its region in screen points.
- **Unchanged captures (7.7):** a capture identical to the last one sent returns a short text instead of the same image, up to three times in a row; `resend: true` or `COMPUTER_USE_RESEND_UNCHANGED=true` sends the image anyway.
- **Off the event loop (7.7):** accessibility walks, element searches, menu bars, captures and (Windows, Linux) activation run on a worker thread, so Stop, cancellation and other requests are answered while they run. macOS walks wait at most 0.5 s per message and 5 s per walk (`timedOut` on a tree, `ax_timeout` on an empty search); Windows UI Automation waits at most 2 s to connect and 5 s per request.
- **v7.6 fixes worth knowing:** the user-active guard no longer refuses the first input call of a fresh server (its clock is seeded from the system's HID idle counter). `process_kill` refuses `pid` below 2 and matches `name` exactly; an ambiguous name returns `ambiguous_name` unless `all: true`. `hold_key` is capped at 10 s. Empty or non-numeric `COMPUTER_USE_MAX_TASKS`, `COMPUTER_USE_TASK_TTL_MS` and `COMPUTER_USE_TASK_POLL_INTERVAL_MS` fall back to their defaults with a stderr note instead of ending start-up.
- **v7.6 launcher:** `dist/launch.js` is the package `bin`. It imports only Node built-ins, checks that `node_modules`, `dist/server.js` and the native addon exist, and when one is missing prints the fix (`npm ci`, `npm run build:ts`, `npm run build:native`) to stderr and exits 2, instead of the host seeing "connection closed" with no reason. `npm run build:ts` builds into `dist.next` and swaps it in, so a server starting mid-build still finds `dist/`.

## The status card: a person can see, pause and stop the agent (7.6.1; on by default on macOS and Windows in 7.7)

On macOS and Windows (and on Linux with `COMPUTER_USE_STATUS_CARD=true`) a small card appears on the first desktop
action; `COMPUTER_USE_STATUS_CARD=false` turns it off. It shows "Agent is using
this Mac · 1:42", the current action as the server resolved it ("click (640, 410) in TextEdit · Untitled", "type 24
chars in Safari · Login"; typed text is never shown), the last few actions with ✓/✕, and two buttons.

- **Pause** refuses every new mutating call with `paused_by_user` and aborts the one in flight; observation tools keep
  working. **Resume** lets mutations through again.
- **Stop** does the same for the rest of the session (`stopped_by_user`) and trips the native emergency-stop latch, so a
  drag or a hold stops mid-gesture. Restart the server to resume. Since 7.7 the button then reads **Close**: it dismisses
  the card, and the agent stays stopped (the server does not open the card again in that session).
- The card also says when the agent is waiting for you to stop typing (`user_active`) or for an approval.
- `control_status` (core, read-only) returns the state, since when, and what the agent is waiting on. An agent that
  receives `paused_by_user` should wait and retry or report; one that receives `stopped_by_user` should report what it
  has and finish.
- The card is excluded from screen capture on macOS and Windows, so the agent never sees its own controls and injected
  text cannot point it at them; it watches the server's pid and closes when the server is gone.
- macOS: a Swift panel compiled on first use (needs the Xcode Command Line Tools, like the capture helper), kept on top.
  Windows: PowerShell and WPF (the lineage of PR #40), kept on top.
- Linux (7.7, opt-in): GTK 3 through python3-gi (`sudo apt install python3-gi gir1.2-gtk-3.0`), on X11 and on GNOME or
  KDE Wayland through XWayland. It is not kept on top: it is a dock window that reserves a 372 px strip on the right of
  the desktop (`_NET_WM_STRUT_PARTIAL`, on every workspace), so maximized windows shrink to make room, and a fullscreen
  window still covers it. X11 cannot exclude a window from capture, so the card reports its rectangle and every capture
  paints it grey (screenshots, `zoom`, `snapshot`, `verify`); a click, press or drag inside it is refused with
  `status_card_protected`, and its buttons are kept off the accessibility bus. Checked on GNOME 46 Wayland, xfwm4 and
  Openbox. It stays opt-in because it takes a strip of the desktop from the person's windows.
- `doctor` reports `status_card`. Hosts embedding the server can drive the same state through `SessionOptions.operatorControl`.

### Hand-off: the person's turn (8.0)

A password or a one-time code is the person's to type. Before `type`, `set_value`, `fill_form`, `multi_edit`, a paste
(`cmd+v`, `ctrl+v`) or a single-character `key`, the server looks for a sign-in or verification screen:

1. The focused field: one the accessibility tree marks protected (a password field) is a wall, as is one labelled as a
   code or password field. A plain text field it knows (an address bar) is not, and the check stops there.
2. The window's title: "Sign in", "Log in", "Verification", "Two-factor" and the like.
3. In a browser (Safari, Chrome, Firefox, Edge, Arc, Brave and others), whose page fields are often not in the tree,
   the window's text by OCR (macOS): a code prompt, or a password field beside a sign-in heading. Kept 3 s per window.

On a wall the call returns `sign_in_required` with `kind` (`sign_in` or `verification`) and `seen` (what gave it away),
and the desktop is handed to the person: the card turns orange and says "Your turn" with what to do, and every mutating
call returns `handed_off` until they press **Resume**, or until the window closes or moves on to a title (and, in a
browser, page text) that is no wall. Observation keeps working, so the agent can tell them and wait.

`hand_off {message, wait_ms?}` does the same at the agent's request, for a CAPTCHA, a payment, a consent or anything
else only the person should do; `wait_ms` waits for Resume and says whether it came. `done_when: "window_gone"` (with
`target_app`) ends it when that window closes, and `done_when: "text_gone"` with `text` when that text leaves it (OCR,
macOS); the condition must hold on two polls in a row, and a person's own pause is never ended by it. With no card
(Linux by default, or `COMPUTER_USE_STATUS_CARD=false`) the person says so in the conversation and the agent calls
`hand_off {action: "done"}`; typing into the same wall is refused again, so this cannot skip the check.

`COMPUTER_USE_AUTH_HANDOFF=off` (`authHandoff: false` for an embedding host) lifts the check, for an operator whose agent
must sign in, such as a test account in a recorded tutorial. No tool argument lifts it.

### Work behind the lock (8.0.2, opt-in)

No system lets an agent click or type in a locked session: on macOS such input types into the lock screen's password
field. `COMPUTER_USE_ALLOW_LOCKED=true` (`allowLocked: true`) lists `locked_mode`, which lets screen-free work go on
behind the lock, with the person's consent:

```typescript
// Before the person locks: they confirm on the status card (task, apps, end time).
await client.callTool('locked_mode', { action: 'arm', task: 'Count unread mail and write it to a file', apps: ['com.apple.mail'], until_minutes: 30 })
// While locked: scripts addressed to those apps, file work and the clipboard run; the rest is locked_route_unavailable.
await client.callTool('run_script', { language: 'applescript', script: 'tell application "Mail" to get unread count of inbox' })
// At unlock the next result carries unlocked_summary; locked_mode {} shows the state.
```

A script that drives the screen (System Events, activate, synthetic keys) or that sends, deletes, buys, posts or shares
is refused; so are deleting files, every click, key and capture, and anything aimed at the lock screen. Hold those for
`ask_person` or `confirm_action`, which show when the person unlocks. It ends at unlock, at its time
(`COMPUTER_USE_LOCKED_MAX_MINUTES`, default 60, at most 480), when someone uses the keyboard or mouse while locked, when
the session closes, on Stop or on `disarm`; only the client that armed it works behind the lock, and audit records of
its calls carry `behind_lock: true`. An administrator blocks it with a managed preference (`AllowLocked` = false in
`ai.zavora.computer-use-mcp`), a policy value (`HKLM\SOFTWARE\Policies\Zavora\ComputerUseMcp`, `AllowLocked` = 0)
or `/etc/computer-use-mcp/policy.json` (`{"allow_locked": false}`, root-owned). It never unlocks, never touches the
password or the lock's settings, and never keeps the screen from locking. Screen routes (one window, keys to one app,
accessibility actions) are admitted only on OS builds where `scripts/measure-locked.mjs` measured them; none is yet.
[Working while the screen is locked](docs/WORKING-WHILE-LOCKED.md) has the detail and the separate-session options.

### Questions on the card, and ending the session (8.0)

A question the agent would otherwise stop and ask in the conversation can go on the card, so the person answers
where they are and the work goes on. `ask_person` takes the shapes of adk-surface `genui` cards (ADK-Rust 3's
replacement for adk-ui): `question` (the title), `detail`, `rows` (label and value, as in `render_card`), `fields` (as in
`render_form`: `text`, `longText`, `number`, `choice` with `options`, `checkbox`; up to six) and `actions` (up to four
button labels; Yes and No by default, Send when there are fields). The card grows to show it in place of its recent
lines; the person fills it in and presses a button; the call returns:

```json
{ "answered": true, "action": "send", "label": "Send", "values": { "name": "Ada", "radius": 12, "smooth": true }, "waitedMs": 8400 }
```

Values come back as their types (a checkbox as a boolean, a number as a number, a choice only if it was offered). It
waits up to `timeout_ms` (default 300000, 5 s to 30 min). `answered: false` comes with a `reason` and a `hint`:
`timeout` (the person may be away), `stopped` (they pressed Stop), `busy` (another question is still showing),
`cancelled`, or `no_card` (Linux without `COMPUTER_USE_STATUS_CARD=true`, or the card turned off): ask in the
conversation then. Two rules from genui hold: a field may not ask for a password, a code or a key (`asks_for_secret`;
use `hand_off` so the person types it into the app), and a button may not read like the card's own controls or a
decision ("Stop", "Approve", "Allow once": `looks_like_control`). Since 8.0 the question's own words count too (a
title asking for a password with any field to type into is refused), spelling tricks are caught (`passw0rd`, `pwd`,
`Passwort`), and a button that starts like a control ("Stop.", "Stop agent") is refused. The card is outside every
capture, so the agent cannot see or press it: only the person answers.

While a question shows, actions are refused with `waiting_for_answer` (observation keeps working). A host may move a
long `ask_person` to the background and let the agent go on (Claude Code does after two minutes); the desktop does not
change until the person answers. On macOS the card gives the keyboard back when the question is answered or taken
down, and the next input activates the target app once, even when it is already in front.

When the work is done, `ask_person {question, finish: true}` shows the end-of-work card with End session and Keep
going. End session returns `{action: "end", finished: true}` and ends the session: every later mutating call returns
`session_finished` (no emergency latch is tripped), held keys come up, apps `prepare_display` hid are shown again, a
live watch stops and the display may sleep. The card turns green, says the work is done, and its button reads Close.
Keep going returns `action: "continue"` and changes nothing.

```typescript
const answer = JSON.parse(text(await client.callTool('ask_person', {
  question: 'Which material for the face?', rows: [{ label: 'Scene', value: 'face.blend' }],
  fields: [{ name: 'material', type: 'choice', options: ['Skin', 'Clay', 'Matcap'] }],
})))
// ... finish the task with answer.values.material ...
await client.callTool('ask_person', { question: 'The face is sculpted and saved. End the session?', finish: true })
```

On macOS the card takes the keyboard only while a text field is showing; on Windows a click in a field activates it;
on Linux the card is a dock, and some window managers give a dock the keyboard only when the field is clicked.

A person can take minutes to answer, and a default MCP client gives up on a request after 60 s. `ask_person` and
`hand_off {wait_ms}` send a progress notification every 20 s while they wait, so a client that resets its timeout on
progress keeps waiting. The in-process client does that when `callTool` is given `onProgress`:

```typescript
await client.callTool('ask_person', { question: 'Is the nose right?', timeout_ms: 1_800_000 }, { timeoutMs: 60_000, onProgress: () => {} })
```

7.7 adds the rest of a person's control, on by default:

- **The emergency chord** `ctrl+alt+escape` stops the agent on macOS and Windows (the card shows it).
  `COMPUTER_USE_EMERGENCY_CHORD` names another chord; `off` disarms it.
- **Taking over pauses the agent.** Deliberate physical input during an action (a click, a key, or a real mouse
  movement; zero-length moves do not count) pauses the agent with `taken_over`. On GNOME Wayland the source is the
  compositor's idle clock minus the agent's own input, so there it takes about 300 ms of sustained input. It resumes by itself 5 s after the
  person stops, and the card says "You took over". `COMPUTER_USE_TAKEOVER=false` turns this off, for a host that moves
  the mouse itself.
- **A locked screen is refused by name.** Input and capture return `screen_locked`, `session_disconnected` (Remote
  Desktop) or `secure_desktop` (Windows UAC and the lock screen) with what to do. Since 8.0.2 the lock is read from
  more than one signal and `screen_locked` names them (`signals`): on macOS also a `loginwindow` lock window on
  screen, on Windows an unknown session state, on Linux also a screen saver on the session bus answering `GetActive`
  and a known locker running (`i3lock`, `swaylock` and others), which logind's `LockedHint` alone missed. An action
  in progress when the screen locks stops there, as for Pause. `control_status` shows `screen: {locked, since,
  signals}`. The Linux agent display is not refused by the person's lock. See
  [Working while the screen is locked](docs/WORKING-WHILE-LOCKED.md).
- **The display stays awake** while the agent works on macOS and Windows, released after ten quiet minutes, when the
  server stops, or (8.0.2) as soon as the screen locks (`COMPUTER_USE_KEEP_AWAKE=false` turns it off). Since 8.0.2 Linux
  holds nothing: the inhibitors the desktop offers also stop the screen from locking.
- **The pointer overlay** (`agent_pointer`) is never in a capture: `NSWindowSharingNone` on macOS,
  `WDA_EXCLUDEFROMCAPTURE` on Windows.

## Default security posture

**Out of the box this server is permissive by design.** With no configuration:
`run_script` executes arbitrary AppleScript/JXA/PowerShell, and `filesystem`
reads and writes anywhere the host process can reach. Nothing prompts for
approval. That default exists so desktop automation works without setup — it is
not a sandbox.

The only rule enabled by default is the sensitive-app gate: an action whose
target is a credential manager (Keychain Access, Passwords, 1Password) requires
approval. Because `run_script` takes no target argument, its script body is
matched against the same app names; a script that addresses a sensitive app
requires approval, and one that addresses a blocked app is denied. That matching
is defense in depth, not a boundary — a script can compose a name at runtime.
Use `COMPUTER_USE_REQUIRE_APPROVAL_FOR=run_script` when unconditional consent is
required.

Harden with the variables below before granting a model desktop access on a
machine that holds anything you care about. `doctor` reports the effective
posture, and `policy_status` returns it as structured data. These defaults did
not change in 7.6; the one change is where an approval token goes (below).

### Approval flow

When a call needs approval (`COMPUTER_USE_REQUIRE_APPROVAL`, `COMPUTER_USE_REQUIRE_APPROVAL_FOR`,
`COMPUTER_USE_DESTRUCTIVE_REQUIRES_APPROVAL`, the sensitive-app gate), it goes one of two ways:

1. **Host elicitation:** the server asks the host, and the person approves in the host's own UI.
2. **A shared token, for headless runs:** the operator sets `COMPUTER_USE_APPROVAL_TOKEN`, and the host (not the model)
   repeats the call with the token in the call's `_meta`:

```json
{ "method": "tools/call",
  "params": { "name": "run_script",
              "arguments": { "language": "applescript", "script": "tell application \"Finder\" to activate" },
              "_meta": { "computer-use/approval_token": "<the configured token>" } } }
```

Since 7.6 no tool schema lists `approval_token`, so a model never sees a credential-shaped field on every mutating tool. The token
is still read from an undeclared `approval_token` argument for existing hosts, and the in-process SDK helpers that take
an `approvalToken` (for example `openaiComputer`) still send it as an argument. `COMPUTER_USE_ADVERTISE_APPROVAL_TOKEN=true`
puts the field back in the schemas. A result that needs approval says so and names the fix; the token is compared in
constant time.

### Access control and approval

| Variable | Effect |
|---|---|
| `COMPUTER_USE_ALLOWED_APPS` | Comma-separated allowlist. When set, mutating tools may only target these apps. `run_script` cannot be checked against it, so it requires approval whenever an allowlist is configured. |
| `COMPUTER_USE_BLOCKED_APPS` | Comma-separated denylist, checked before everything else. Also denies a `run_script` body that names a blocked app. |
| `COMPUTER_USE_CREDENTIAL_APPS` | Overrides the built-in sensitive-app list. Set to an empty string to opt out entirely. |
| `COMPUTER_USE_REQUIRE_APPROVAL=true` | Every mutating tool requires approval. |
| `COMPUTER_USE_REQUIRE_APPROVAL_FOR` | Comma-separated tool names that always require approval. |
| `COMPUTER_USE_DESTRUCTIVE_REQUIRES_APPROVAL=true` | Require approval for `run_script`, `process_kill --kill`, `registry` set/delete, and `filesystem` write/copy/move/delete. |
| `COMPUTER_USE_APPROVAL_TOKEN` | Shared secret for headless approval. Since 7.6 pass it in the call's `_meta["computer-use/approval_token"]`; it is no longer in any tool schema, and an undeclared `approval_token` argument still works for compatibility. Compared in constant time. Without it, approval needs host elicitation. |
| `COMPUTER_USE_FS_ROOTS` | Confine `filesystem` to comma-separated absolute roots, checked on both `path` and `destination` after `..`/symlink resolution. Unset = unrestricted. |
| `COMPUTER_USE_SCRIPT_ENV_ALLOWLIST` | Comma-separated env names a model-authored script may inherit. Secret-shaped and high-risk variables are stripped by default; supervisor/remote authority is never inheritable, even through this list. |
| `COMPUTER_USE_AUDIT_LOG` | Path to a JSONL audit log, or `true`/`false`. Defaults on to `~/.computer-use-mcp/audit.jsonl`. Sensitive argument values are dropped, not hashed. |
| `COMPUTER_USE_REQUEST_STATE_SECRET` | Signing key for multi-round-trip request state (valid two minutes since 8.0). Unset = a random per-process key, so approvals never survive a restart. |
| `COMPUTER_USE_REQUEST_STATE_SECRET_PREVIOUS` | 8.0: the secret before a rotation; it still verifies (never mints) request state for up to its two minutes. |
| `COMPUTER_USE_CONFIRM_LABELS` | 8.0: comma-separated control labels (`Send,Buy,Delete`) whose click waits for the person to confirm on the card (or the host's elicitation). Off until set. |
| `COMPUTER_USE_MODE` | 8.0: `background` keeps the session in background mode (no activation, no pointer, no hardware input; `would_take_over` otherwise), and the agent cannot leave it. Unset, the agent may choose with `set_mode`. |
| `COMPUTER_USE_MASK_SECRETS` | 8.0 (macOS): `false` stops painting password fields black in captures and OCR reads. |

### Surface and behavior

| Variable | Effect |
|---|---|
| `COMPUTER_USE_PROFILE` | `core \| desktop \| ax \| scripting \| windows-admin \| full` (default `desktop` since 7.6; on macOS 42 tools against 96 for `full`). Bounds the maximum exposed tool surface. Profiles nest: core, then desktop, then ax, scripting or windows-admin, then full. |
| `COMPUTER_USE_ACTIVE_PROFILE` | Starting profile within that bound; may be narrowed at runtime but never widened past `COMPUTER_USE_PROFILE`. |
| `COMPUTER_USE_NATIVE_PATH` | Override native `.node` resolution (else: the platform package npm installed, `@zavora-ai/computer-use-mcp-<platform>-<arch>`, then a checkout's build in the package root; since 7.7.0 the npm package carries no binary of its own). |
| `COMPUTER_USE_ADVERTISE_APPROVAL_TOKEN=true` | v7.6: advertise `approval_token` on every mutating tool's schema again, as before 7.6 (off by default; the token is accepted in `_meta` either way). |
| `COMPUTER_USE_FULL_WIRE_META=true` | v7.6: put all seven `computer-use/*` `_meta` fields on every listed tool, as before 7.6 (default: `focusRequired` and `mutates` only; `get_tool_metadata` always returns the full set). |
| `COMPUTER_USE_LEGACY_FOCUS_TAG=true` | Restore the legacy `[focusRequired: X]` description suffix (off by default in v7; still in `_meta` / `get_tool_metadata`). |
| `COMPUTER_USE_STRUCTURED_CONTENT=false` | Legacy text-only results (omits `structuredContent` + `outputSchema`). |
| `COMPUTER_USE_PREPARE_KEEP_VISIBLE` | Comma-separated bundle IDs that `focus_strategy: "prepare_display"` must not hide. Defaults to the target plus the terminal. |
| `COMPUTER_USE_SPACES_BACKEND` | `auto \| yabai \| mission_control \| cgs` — virtual-desktop backend selection on macOS. |
| `COMPUTER_USE_PROVIDER`, `COMPUTER_USE_WIDTH`, `COMPUTER_USE_QUALITY`, `COMPUTER_USE_VISION` | Screenshot defaults: provider preset, width, JPEG quality (`0` = PNG), and whether vision is enabled. |
| `COMPUTER_USE_STATUS_CARD` | The desktop status card (macOS, Windows, Linux): what the agent is doing, Pause/Resume, Stop. 7.7: on by default on macOS and Windows (`false` turns it off); opt-in (`true`) on Linux. The card never appears in screenshots (on Linux it is painted out) and closes when the server exits. |
| `COMPUTER_USE_EMERGENCY_CHORD` | 7.7: the chord that stops the agent (default `ctrl+alt+escape` on macOS and Windows); `off` disarms it. |
| `COMPUTER_USE_AUTH_HANDOFF` | 8.0: `off` lets the agent type into sign-in and verification screens (a test account in a recorded tutorial). By default such typing returns `sign_in_required` and hands the desktop to the person until they press Resume or the sign-in window moves on. |
| `COMPUTER_USE_POINTER_CAPTURABLE` | 8.0: `true` lets screen recordings show the agent's overlay pointer (the agent's own captures still leave it out). |
| `COMPUTER_USE_RECORDING_DIR`, `COMPUTER_USE_RECORDING_RETENTION_DAYS` | 8.0: where `record_screen` keeps videos (default `~/.computer-use-mcp/recordings`, owner-only) and for how many days (default 7; 0 keeps them). Only files the server named are deleted. |
| `COMPUTER_USE_TREE_DIR` | 8.0: where task trees and their checkpoints are kept (default `~/.computer-use-mcp/trees`, owner-only). |
| `COMPUTER_USE_LAYOUT_DIR` | 8.0: where `arrange_windows` keeps named layouts (default `~/.computer-use-mcp/layouts`, owner-only). |
| `COMPUTER_USE_DOCK_DOMAIN` | 8.0 (macOS, for checks): `dock` reads and writes this preferences domain instead of `com.apple.dock`, and never restarts the Dock, so a test leaves the person's Dock alone. |
| `COMPUTER_USE_OPEN_SCHEMES` | 8.0: comma-separated link schemes `open_application {path}` may open besides web, mail, phone, maps and settings (`zoommtg,slack`). Other schemes are refused: an app's own scheme can make it act. |
| `COMPUTER_USE_POINTER_MOTION` | 8.0: `glide` makes clicks, `click_text`, drags, scrolls and button presses travel from where the pointer is (eased, 1.5 px per ms, 120 to 600 ms) instead of jumping, for a person watching or a screen recording; `pointerMotion` for an embedding host. Default `jump`. |
| `COMPUTER_USE_TAKEOVER` | 7.7: `false` stops deliberate physical input from pausing the agent (`taken_over`). On by default. |
| `COMPUTER_USE_KEEP_AWAKE` | 7.7: `false` stops the server keeping the display awake while an agent works. 8.0.2: released when the screen locks; never held on Linux. |
| `COMPUTER_USE_ALLOW_LOCKED` | 8.0.2: `true` lists `locked_mode`: screen-free work (scripts to the allowed apps, files, the clipboard) behind the lock, after the person agrees on the card. An administrator's block wins (see *Work behind the lock*). |
| `COMPUTER_USE_LOCKED_MAX_MINUTES` | 8.0.2: the longest a locked-mode arm may last (default 60, at most 480). |
| `COMPUTER_USE_HELPER_SERVE` | 7.7 (macOS): `false` starts the capture helper once per call instead of keeping one running. |
| `COMPUTER_USE_STROKES` | 8.0: `true` lists the stroke tools (`mouse_strokes`, `measure_capture`, `stroke_loop`), as `strokes: true` does for an embedding host. Off by default: they are for brush work in apps that draw their own canvas, and add about 31,000 bytes to the tool list. |
| `COMPUTER_USE_LIVE` | 7.8: `true` lists the live share tools (`live_watch`, `live_events`) on any server, as `live: true` does for an embedding host. Off by default: watching is for a host with a person in the loop. |
| `COMPUTER_USE_BLENDER` | 8.0 (experimental): `true` lists the read-only Blender bridge tools (`blender_view`, `blender_locate`, `blender_measure`, `blender_state`) and adds `blender_bridge` to `doctor`, as `blender: true` does for an embedding host. Blender must run the add-on in `libexec/blender-bridge`. `COMPUTER_USE_BLENDER_BRIDGE_DIR` names another folder for the add-on's port-and-token file (set it for Blender and the server alike). |
| `COMPUTER_USE_RESEND_UNCHANGED` | 7.7: `true` sends a capture's image even when it is identical to the last one sent. |
| `COMPUTER_USE_SCRAPE_ALLOW_PRIVATE`, `COMPUTER_USE_SCRAPE_ALLOWED_HOSTS` | 7.7: `scrape` fetches public addresses only (each redirect checked). `true` lifts the rule; a comma-separated host list allows those hosts whatever they resolve to. |
| `COMPUTER_USE_WINDOWS_DPI_AWARENESS` | 7.7 (Windows): the process is per-monitor DPI aware (v2), so every coordinate is a physical pixel; `unaware` restores the coordinates virtualised to 96 DPI. |
| `COMPUTER_USE_LINUX_INPUT` | Linux input route: `auto` (default), `libei`, `ydotool` or `xtest`. On Wayland `auto` uses the RemoteDesktop portal and libei where the desktop offers it (GNOME 46+, KDE Plasma 6.1+): the person approves once in a system dialog, the choice is remembered (restore token in `~/.local/state/computer-use-mcp/`), and no root daemon or `/dev/uinput` is needed. Without the portal it uses a working ydotool, and otherwise refuses with the fix; `xtest` drives XWayland windows only. `COMPUTER_USE_PORTAL_WAIT_MS` (default 25000) is how long the first input waits for the dialog, and `COMPUTER_USE_DEBUG_LIBEI=true` traces the portal and libei steps to stderr. |
| `COMPUTER_USE_USER_IDLE_MS` | v7.5: refuse to activate an app or post keyboard/mouse input within this many ms of the user's last physical input (default `4000` on macOS; `0` disables; Windows and Linux only when set). Such a call returns `user_active` unless it passes `force: true` or uses `delivery: "pid"`. The guard needs Input Monitoring for the host app; without it the guard allows everything and `doctor` reports the clock as unavailable. |

### Hosting and runtime

| Variable | Effect |
|---|---|
| `COMPUTER_USE_HTTP_HOST`, `COMPUTER_USE_HTTP_PORT` | Bind address and port for `computer-use-mcp-http` (default `127.0.0.1:3100`). The bundled runner refuses any non-loopback host. |
| `COMPUTER_USE_MAX_TASKS`, `COMPUTER_USE_TASK_TTL_MS`, `COMPUTER_USE_TASK_POLL_INTERVAL_MS` | Tasks-extension concurrency per owner (16), record TTL (1h), and poll hint (1s). An empty or non-numeric value falls back to the default with a stderr note (7.6). |
| `COMPUTER_USE_PRINCIPAL_ID`, `COMPUTER_USE_SESSION_ID` | Identity labels for audit records in host-managed deployments (`principal`, `session`; 8.0). Each record also carries the MCP client's name and version, and an HTTP host's verified principal. |
| `COMPUTER_USE_SKILLS` | 8.0: `false` stops serving the bundled skills over MCP (`skills: false` for an embedding host). |
| `COMPUTER_USE_SUPERVISOR_*`, `COMPUTER_USE_REMOTE_*` | Control-plane configuration for the optional supervisor and remote packages. Never inherited by scripts.


**v7.1 MCP behavior:**
- Legacy MCP clients continue through `initialize`; no tool names or v7 input schemas changed.
- MCP 2026-07-28 clients use stateless requests, `server/discover`, per-request identity/capabilities, cache hints, MRTR, and `subscriptions/listen`.
- The `io.modelcontextprotocol/tasks` extension is opt-in and server-directed for selected long-running read-only calls (`scrape`, `get_ui_tree`, `get_app_dictionary`, `snapshot {use_vision}`; since 8.0 never `wait`). Extension-aware hosts poll `tasks/get`; stock clients should omit the extension capability and receive synchronous results.
- `computer-use-mcp-http` serves the bundled loopback-only HTTP endpoint. Remote hosts must embed `createComputerUseHttpHandler`, validate OAuth themselves, and pass only verified `authInfo`.
- Tool annotations are descriptive hints, never an authorization boundary.

**v7.2 behavior changes:**
- Advertised schema defaults now reach handlers, so an omitted argument behaves exactly like its documented default. `snapshot` no longer returns a UI tree unless `use_vision: true`, and `multi_select` is additive unless you pass `press_ctrl: false`.
- Malformed arguments return a structured `invalid_arguments` result instead of a JSON-RPC fault.
- `run_script` is matched against the sensitive-app and blocked-app lists by script body, since it has no target argument.
- The cross-process session lock records a renewed lease, so a crashed holder whose PID is recycled no longer wedges every mutating tool.
- `resize_window` quotes `window_name` for PowerShell and AppleScript rather than interpolating it.

## Tool priority guidance

Desktop computer use should be your **last resort**. Always prefer more precise tools:

1. **Connector / integration** — structured APIs, MCP connectors, app-specific plugins
2. **Shell / filesystem** — terminal commands, file I/O, CLI tools
3. **Browser automation** — Playwright, Puppeteer, Browser Use for web pages
4. **Desktop computer use** — this package, for native desktop apps, simulators, installers, modal dialogs, and UI-only workflows

Desktop control works for anything on screen, but structured tools are faster, more reliable, and easier to recover from.
The server's own instructions (generated per platform and profile since 7.6) say the same: the app's own API or MCP
server first, this server for what has no API.

## Quick setup for any agent

The server speaks both legacy and MCP 2026-07-28 over stdio. Start it with:

```bash
npx --yes @zavora-ai/computer-use-mcp
```

Any agent framework with MCP support can connect to it immediately.

## macOS permissions: which program, and macOS 27.3 (8.0)

**Which program macOS checks.** macOS holds a program started from an app to that app's grants, so from Terminal,
iTerm or another terminal (Claude Code, Codex) grant the terminal. Claude Desktop is different: it starts a local server
through `Claude.app/Contents/Helpers/disclaimer`, which hands the server responsibility for its own permissions, so
macOS checks the `node` that runs it, not Claude. Measured on macOS 26.2: the same `node` read as trusted for
Accessibility and Screen Recording when started from Terminal, and as not trusted when started through that launcher.
`doctor` says which program it is (`grant_holder`) and gives its path. A `node` under Homebrew's Cellar, nvm, fnm,
Volta, asdf or mise moves to a new path on each upgrade, and a grant made to the old path stops matching.

**Where the permission is.**

| macOS | Pane |
|---|---|
| 26 and earlier | Privacy & Security › Accessibility |
| 27.0 to 27.2 | Privacy & Security › Device Control and Data Access (the same list, renamed) |
| 27.3 and later | Privacy & Security › System & App Protection Override (Accessibility keeps only assistive technology) |

**macOS 27.3.** Apple's notes (developer news, 2026-11-16; support article 149699): the person adds the host with +
and chooses **Choose Apps** (only the apps listed, each At Any Time or Ask First) or **Override System Protections**
(every app, after five warnings and a password). A grant made before 27.3 carries over and covers every app: do not
remove it. A blue menu bar indicator shows while an app controls another; it names the host, not the agent, and has no
pause or stop, so the status card stays the person's control. Developers testing the betas (Cindy, TypeWhisper,
Whytap, Hammerspoon 2) report what Choose Apps does to a host like this one:

| Under Choose Apps | On the 27.3 betas |
|---|---|
| Accessibility actions in a chosen app (`click_element`, `set_value`, `fill_form`) | Work; with Ask First the first call fails while macOS asks the person |
| Keys and text with `delivery: "pid"` to a chosen app | Arrive |
| System-wide clicks, drags, scrolls, strokes and pen | Dropped without an error, even to a chosen app in front |
| An app not chosen | Refused (`accessibility_permission_denied`) |
| The system-wide focused element and hit test | Refused; the server asks the app instead (8.0) |

So coordinate, drawing and pen work (Blender, Unreal, games) needs Override System Protections, which Apple warns lifts
its protections for that app. The betas also stopped showing the permission prompt: add the host (and, for the
user-active guard, Input Monitoring) by hand with +. On the betas the new list was reported to take only apps, not a bare
program such as `node`; if it will not take it, run the server from a terminal app and grant the terminal.

**What the server does.** `doctor` reads Accessibility, Screen Recording, posting events and listening to them without
prompting, and on 27.3 reports a host that may use accessibility but not post events (`input_events: warn`). Every
system-wide input result then carries `possible_cause`, with the routes that still work. `doctor {fix: true}` opens
Privacy & Security itself on 27.3 (Apple says the old Accessibility link was never documented, and it opens nothing
there). None of this has run on a 27.3 machine yet: the release run (R2 in `docs/specs/v8/tasks.md`) tries each grant
on the release candidate.

## Codex

Codex reads local MCP servers from `~/.codex/config.toml`:

```toml
[mcp_servers.computer-use]
command = "npx"
args = ["--yes", "--prefer-offline", "@zavora-ai/computer-use-mcp"]
```

You can confirm the server is available with:

```bash
codex mcp list
```

## Cursor

Cursor reads MCP servers from `~/.cursor/mcp.json` (every project) or
`.cursor/mcp.json` inside a project (that project only):

```json
{
  "mcpServers": {
    "computer-use": {
      "command": "npx",
      "args": ["--yes", "--prefer-offline", "@zavora-ai/computer-use-mcp"]
    }
  }
}
```

Open **Customize** in the sidebar (Cursor Settings › MCP on older releases): the
server shows as connected with its tools listed. Cursor asks before running an
MCP tool by default, so the first `screenshot` or `left_click` prompts; allowlist
the tools you want to run unattended and keep the prompt for input and
`run_script`. Add an `env` block to the same entry to narrow the surface
(`"COMPUTER_USE_PROFILE": "core"`), or point `command`/`args` at `node` and a
checkout's `dist/server.js` to run a source build.

**Cursor is the host process on macOS.** Cursor spawns the server, and macOS
holds a program started from an app to that app's grants, so the permissions are
Cursor's, not `node`'s or your terminal's. Enable **Cursor** in System Settings ›
Privacy & Security › **Accessibility** (**Device Control and Data Access** on
macOS 27.0 to 27.2, **System & App Protection Override** from 27.3; see *macOS
permissions* above) and **Screen & System Audio Recording**, allow it under
**Automation** when `run_script` first targets an app, then restart Cursor.
Without it, input tools refuse with `accessibility_permission_denied` rather than
silently doing nothing. Ask the agent to run `doctor` from inside Cursor: its
`grant_holder` line names the program macOS checks, and a `doctor` run from a
terminal reports the terminal's grants, not Cursor's.

**Reading code and driving the machine in one loop.** Cursor already reads and
edits the codebase; this server lets the same agent operate the running
application and compare the two. Prompts that use both:

- *"Read `src/login-form.tsx`, start the app, submit the form on screen with a
  wrong password, and tell me whether the error state matches the code."*
- *"Reproduce the bug in issue #12: open the app, follow the steps from the issue,
  and take a screenshot after each one."*
- *"Read `test/smoke.mjs`, run it, then check the screenshot against what the
  test asserts."*

## Claude (Anthropic)

### Claude Desktop

Add to your Claude Desktop config:
- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "computer-use": {
      "command": "npx",
      "args": ["--yes", "--prefer-offline", "@zavora-ai/computer-use-mcp"]
    }
  }
}
```

Restart Claude Desktop. Claude will automatically use the tools when asked to interact with your computer.

**On macOS, grant the permissions to `node`, not Claude.** Claude Desktop starts a local server through a launcher that
hands it responsibility for its own permissions, so macOS checks the `node` that runs it (measured on macOS 26.2; see
*macOS permissions* above). Ask the agent to run `doctor`: `grant_holder` gives the path. Add that path under
Accessibility and Screen & System Audio Recording with + (Cmd+Shift+G, then paste it) and restart Claude Desktop. A
`node` under Homebrew's Cellar or a version manager moves with each upgrade, and the grant then stops matching; a Node
at a fixed path keeps it.

**Example prompts:**
- *"Take a screenshot and tell me what's on my screen"*
- *"Open Notepad, write a short poem, and save it to the desktop"* (Windows)
- *"Open Safari, go to github.com, and find the trending repositories"* (macOS)
- *"List all virtual desktops and create a new one"*

### Claude API (programmatic)

```typescript
import Anthropic from '@anthropic-ai/sdk'
import { createComputerUseServer } from '@zavora-ai/computer-use-mcp'
import { connectInProcess } from '@zavora-ai/computer-use-mcp/client'

// Start the MCP server in-process. The default profile is `desktop` (42 tools on macOS, about 12k tokens of
// schemas); pass createComputerUseServer({ profile: 'full' }) for every tool.
const server = createComputerUseServer()
const mcpClient = await connectInProcess(server)

// List available tools to pass to Claude
const tools = await mcpClient.listTools()

const anthropic = new Anthropic()

// Agent loop
async function runAgent(task: string) {
  const messages: any[] = [{ role: 'user', content: task }]

  while (true) {
    const response = await anthropic.messages.create({
      model: 'claude-opus-5-5',
      max_tokens: 4096,
      tools: tools.map(t => ({
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema
      })),
      messages,
    })

    if (response.stop_reason !== 'tool_use') break

    // Execute tool calls
    const toolResults = []
    for (const block of response.content) {
      if (block.type === 'tool_use') {
        const result = await mcpClient.callTool(block.name, block.input as any)
        toolResults.push({
          type: 'tool_result',
          tool_use_id: block.id,
          content: result.content,
        })
      }
    }

    messages.push({ role: 'assistant', content: response.content })
    if (toolResults.length) {
      messages.push({ role: 'user', content: toolResults })
    }
  }

  await mcpClient.close()
}

await runAgent('Open Calculator and compute 123 * 456')
```

## OpenAI (Chat Completions)

```typescript
import OpenAI from 'openai'
import { createComputerUseServer } from '@zavora-ai/computer-use-mcp'
import { connectInProcess } from '@zavora-ai/computer-use-mcp/client'

const server = createComputerUseServer()
const mcpClient = await connectInProcess(server)
const openai = new OpenAI()

// Wrap MCP tools as OpenAI function tools
const tools = (await mcpClient.listTools()).map(t => ({
  type: 'function' as const,
  function: {
    name: t.name,
    description: t.description ?? '',
    parameters: t.inputSchema,
  },
}))

async function runAgent(task: string) {
  const messages: any[] = [{ role: 'user', content: task }]

  while (true) {
    const response = await openai.chat.completions.create({
      model: 'gpt-4o',
      messages,
      tools,
      tool_choice: 'auto',
    })

    const msg = response.choices[0].message
    messages.push(msg)

    if (!msg.tool_calls?.length) break

    for (const call of msg.tool_calls) {
      const args = JSON.parse(call.function.arguments)
      const result = await mcpClient.callTool(call.function.name, args)
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify(result.content),
      })
    }
  }

  await mcpClient.close()
}

await runAgent('Take a screenshot and describe what you see')
```

## LangChain / LangGraph

```typescript
import { ChatAnthropic } from '@langchain/anthropic'
import { createComputerUseServer } from '@zavora-ai/computer-use-mcp'
import { connectInProcess } from '@zavora-ai/computer-use-mcp/client'

const server = createComputerUseServer()
const mcpClient = await connectInProcess(server)

// Wrap as LangChain tools
import { DynamicStructuredTool } from '@langchain/core/tools'

const tools = (await mcpClient.listTools()).map(t =>
  new DynamicStructuredTool({
    name: t.name,
    description: t.description ?? '',
    // Pass the advertised JSON Schema through. Substituting an empty schema
    // hides every parameter from the model and guarantees malformed calls.
    schema: t.inputSchema,
    func: async (args) => {
      const result = await mcpClient.callTool(t.name, args)
      return result.content.map(c => c.type === 'text' ? c.text : '[image]').join('\n')
    },
  })
)

const model = new ChatAnthropic({ model: 'claude-opus-5-5' }).bindTools(tools)
// Use with LangGraph agent executor as normal
```

## Pick the right approach first

Before screenshot + click, discover the app with `discover_applications({query: "office", include_capabilities: true})` when its identity is unknown. Use the returned `targetApp` for targeting; installed launch IDs are not always process IDs. Then use `get_tool_guide` and `get_app_capabilities` to choose the approach. Discovery never launches apps and is bounded to standard registration locations.

### macOS example
```typescript
const guide = JSON.parse((await client.getToolGuide('rename a file in Finder'))
  .content.find(c => c.type === 'text')!.text)
// → { approach: "scripting", toolSequence: ["run_script"] }

const caps = JSON.parse((await client.getAppCapabilities('com.apple.Finder'))
  .content.find(c => c.type === 'text')!.text)
// → { scriptable: true, accessible: true, accessibility: { nodes, hasControls }, ... }
//   `accessible` means the tree has real controls (hasControls), not just that the app has a window.

await client.runScript('applescript',
  'tell application "Finder" to set name of file "old.txt" of desktop to "new.txt"')
```

### Windows example
```typescript
const guide = JSON.parse((await client.getToolGuide('copy files to desktop'))
  .content.find(c => c.type === 'text')!.text)
// → { approach: "scripting", toolSequence: ["filesystem", "run_script"] }

const caps = JSON.parse((await client.getAppCapabilities('notepad.exe'))
  .content.find(c => c.type === 'text')!.text)
// → { scriptable: false, powershell: true, accessible: true, running: true }

// Use filesystem tool for file ops
await client.callTool('filesystem', { mode: 'copy', path: 'report.txt', destination: 'C:\\Users\\Me\\Desktop\\report.txt' })

// Or PowerShell for complex tasks
await client.runScript('powershell', 'Get-ChildItem C:\\Users\\Me\\Desktop | Sort-Object LastWriteTime')
```

### Approach priority (high → low)

**macOS:**
1. **Scripting (`run_script`)** — AppleScript / JXA. Best for Mail, Safari, Finder, Numbers, Music, Messages, Notes, Calendar.
2. **Accessibility (`click_element`, `set_value`, `select_menu_item`, `fill_form`)** — Works for most GUI apps that expose AX.
3. **OCR (`read_window_text`, `click_text`, `wait_for_text`)** — For apps that draw their own UI (Unreal, Blender, games, Electron canvases), where the accessibility tree is empty. On-device, covered windows too.
4. **Coordinates (`click`, `type`, `key`)** — Fallback when nothing else works.

**Windows:**
1. **Built-in tools (`filesystem`, `registry`, `process_kill`)** — Direct operations without GUI interaction.
2. **PowerShell (`run_script`)** — System automation, COM objects, .NET calls.
3. **Accessibility (`click_element`, `set_value`, `fill_form`)** — UI Automation for GUI apps.
4. **Coordinates (`click`, `type`, `key`)** — Fallback when nothing else works. (The OCR tools are macOS-only; use `screenshot` and `zoom` on a self-drawn app.)

### Applications with no accessible controls

Some applications draw their entire interface themselves and expose nothing to the
accessibility tree. Blender is the clearest example: `get_ui_tree` returns six
nodes — the window, its three title-bar buttons, a group and the title text — and
`find_element` for `File`, `Add` or `Render` finds nothing, because those menus are
painted in OpenGL. Its native macOS menu bar carries only Apple, Blender and
Window. `discover_applications` reports `scriptable: false, accessible: false`.

For these, every action is a coordinate or a keystroke read from pixels (`skills/blender-direct` is a worked route
through Blender 5.3, every gesture checked against it). On macOS,
start with OCR (see *Apps that draw their own UI* below): `read_window_text` returns the
text on screen with boxes, and `click_text` clicks a label by what it says, so many
dialogs and menus need no coordinates at all. When text is not enough:

- `screenshot` and `zoom` to see. Capture the window, not the desktop, and read
  `get_window` bounds plus the returned image size to map image pixels back to
  logical desktop coordinates — the capture is scaled. With a session target set,
  `screenshot` captures that window; pass `full_screen: true` for the whole screen.
- `mouse_drag` for navigation. A 3D viewport orbits on a middle-button drag, pans
  on shift+middle and zooms on ctrl+middle; none of that is expressible with the
  single-button `left_click_drag`. Motion is interpolated because these
  applications integrate incremental movement and ignore a jump to the endpoint.
- `mouse_move` before `key`. Blender routes hotkeys to whichever editor the
  pointer is over, so position the pointer first, then press.
- `scroll` for wheel zoom, with `modifiers` for ctrl+wheel and shift+wheel.
- `click {modifiers: ["alt"]}` and `mouse_drag {hold_keys, key_presses, pressure}` for the gestures a mouse and
  keyboard make together: alt+click a loop, hold C while clicking, press R mid-drag, draw with a pen.

```typescript
// Orbit a 3D viewport: middle-button drag across the centre of the window.
await client.callTool('mouse_drag', {
  path: [[cx, cy], [cx + 260, cy - 120]],
  button: 'middle',
  steps: 16,
  target_window_id: windowId,
  focus_strategy: 'strict',
})
// Pan instead, by holding shift for the whole gesture.
await client.callTool('mouse_drag', {
  path: [[cx, cy], [cx + 150, cy]], button: 'middle', modifiers: ['shift'], target_window_id: windowId,
})
```

Expect to verify visually after each step rather than trusting that an action
landed: there is no accessible state to read back.

### When `find_element` / `click_element` fails

Accessibility observations mark sensitive controls with value-free
`sensitive`/`sensitivitySignals` facts and return `value: null`; never infer or
request the hidden value. Treat ambiguous sensitive fields as unavailable and
ask the user to complete them directly.

The error payload includes ranked-by-similarity label suggestions. Use them instead of retrying blindly:

```typescript
// clickElement(windowId, role, label, opts?) — the window comes first.
const r = await client.clickElement(windowId, 'AXButton', 'Sumbit')
if (r.isError) {
  const err = JSON.parse(r.content[0].text)
  // err.similarLabels might be ["Submit", "Submit Form", "Send"]
  await client.clickElement(windowId, 'AXButton', err.similarLabels[0])
}
```

### When `select_menu_item` misses

The error returns `availableMenus` — the full menu bar structure — so you can adjust the path without another observation call:

```typescript
// selectMenuItem(bundleId, menu, item, submenu?, opts?) — `item` is the leaf,
// `submenu` is the optional level between `menu` and `item`.
const r = await client.selectMenuItem('com.apple.TextEdit', 'File', 'Save As…')
if (r.isError) {
  const err = JSON.parse(r.content[0].text)
  // err.availableMenus lets you find the right path (e.g. File ▸ Duplicate)
}
```

### Virtual Desktops / Spaces

The Spaces tools exist on macOS and Windows only; they are in the `windows-admin` and `full` profiles, not the default `desktop` one, and are neither listed nor callable on Linux.

**macOS:** `list_spaces` and `get_active_space` are reliable read-only tools. Space creation via CGS is not exposed (silently no-ops on SIP-enabled Macs).

**Windows:** Full virtual desktop lifecycle is supported:
```typescript
// List desktops
const spaces = await client.listSpaces()
// → { supported: true, displays: [{ spaces: [{ name: "Desktop 1", uuid: "{...}" }, ...] }] }

// Create a new desktop (Ctrl+Win+D)
const created = await client.createAgentSpace()
// → { created: true, name: "Desktop 4", space_id: "{...}" }  ← a GUID string on Windows

// Do work on the new desktop...
await client.callTool('run_script', { language: 'powershell', script: 'Start-Process notepad' })

// Close the desktop when done (Ctrl+Win+F4). Windows always closes the current
// desktop, so space_id is accepted and ignored; pass it through for traceability.
const { space_id } = JSON.parse(created.content.find(c => c.type === 'text').text)
await client.callTool('destroy_space', { space_id })

// Switch between desktops with keyboard shortcuts
await client.key('ctrl+win+left')   // previous desktop
await client.key('ctrl+win+right')  // next desktop
```

### When to use `focus_strategy: "prepare_display"` (v5.2)

If your mutating call returned a `FocusFailure` payload whose `frontmostAfter` shows a third-party app (screenshot watcher, notification panel, overlay) that you don't control, retry with `focus_strategy: "prepare_display"`. The session will hide every regular app except your target and the terminal, then activate — nothing else on screen can race you to the front.

```typescript
// Insert ▸ Shape ▸ Oval — the leaf is `item`, the level above it is `submenu`.
const first = await client.selectMenuItem('com.apple.freeform', 'Insert', 'Oval', 'Shape')
if (first.isError) {
  // Second try with the hammer: hide every other app first.
  await client.selectMenuItem('com.apple.freeform', 'Insert', 'Oval', 'Shape', {
    focusStrategy: 'prepare_display',
  })
}
```

The tool response gains a trailing JSON block with `hiddenBundleIds`. Save it so you can restore the user's layout with `unhide_app` after your automation finishes. Don't call `prepare_display` on every action — it's disruptive UX; use it only after a focus race has been observed.

## Best practices for agents

### Use window-level targeting for multi-window apps

When an app has multiple windows (e.g., a spreadsheet and a settings dialog), use `target_window_id` instead of `target_app` to ensure input goes to the right window:

```typescript
// 1. List windows to find the one you want
const windows = await client.listWindows('com.apple.iWork.Numbers')
// 2. Pick the target window from the list
const targetId = 12345  // from the list_windows response
// 3. Use target_window_id for precise targeting
await client.key('command+v', undefined, { targetWindowId: targetId, focusStrategy: 'strict' })
```

### Always specify `target_app` or `target_window_id`, or set the session target once

Agents should explicitly target the app or window they want to control to avoid sending keystrokes to the wrong place:

```typescript
// macOS — use bundle IDs
await client.type('Hello', 'com.apple.TextEdit')
await client.key('command+s', 'com.apple.TextEdit')

// Windows — use process names
await client.type('Hello', 'notepad.exe')
await client.key('ctrl+s', 'notepad.exe')
```

Since 7.6 you can name the target once with `set_target` and omit it on later input and capture calls. `get_target`
shows it and whether the window is still on screen; `set_target {clear: true}` removes it.

```typescript
await client.callTool('set_target', { app: 'com.apple.TextEdit' })       // or { window_id } or { app, title }
await client.callTool('click', { coordinate: [320, 240] })               // goes to TextEdit
await client.callTool('click', { coordinate: [320, 240], button: 'right' })
await client.callTool('click', { coordinate: [320, 240], count: 2 })     // double-click
await client.callTool('get_target', {})
await client.callTool('set_target', { clear: true })
```

`click` takes `button` (`left`, `right`, `middle`) and `count` (1, 2 or 3), plus the same targeting and `delivery`
arguments as `key` and `type`. The older `left_click`, `right_click`, `middle_click`, `double_click` and `triple_click`
are thin aliases of it: still listed, still accepting `target_app`, `target_window_id`, `delivery` and `force`. (The
SDK helpers `client.click`, `client.doubleClick` and so on call those aliases.) An explicit `target_app` or
`target_window_id` on a call always wins over the session target.

### Wait for the thing, don't sleep

Instead of `wait` plus a screenshot, let the server poll. None of these activates the app or moves the cursor.

```typescript
// A dialog appears (any platform)
await client.callTool('wait_for_window', { target_app: 'com.epicgames.UnrealEditor', kind: 'dialog', timeout_ms: 15000 })
// Text appears in a window, or goes away (macOS, OCR)
await client.callTool('wait_for_text', { target_app: 'com.epicgames.UnrealEditor', text: 'Compiling', gone: true, timeout_ms: 60000 })
// The window has stopped changing for 800 ms (macOS, two identical captures in a row)
await client.callTool('wait_for_stable', { target_app: 'org.blenderfoundation.blender', quiet_ms: 800 })
```

`wait_for_stable` hashes the whole window, or only `region` (the helper crops it; `regionApplied: true` since 7.7), and
`quiet_ms: 0` returns after one capture with its hash. On a timeout the error says what was last
seen (the last lines read, or how many changes happened).

### Record once, replay with a check on every step (8.0)

Exploring an app costs many turns; repeating what worked should cost one call per thirty steps. The session keeps every
step-tool action that succeeded (the last 300, with the window each was aimed at). `export_steps` turns them into
`run_steps` arguments:

```typescript
await client.callTool('export_steps', { action: 'start' })   // check each action from here
// ... do the task once: clicks, keys, drags, waits ...
const { batches, unchecked, redacted } = JSON.parse(text(await client.callTool('export_steps', { action: 'stop' })))
// Later, or in another session with the window at the same size:
for (const batch of batches) await client.callTool('run_steps', batch)
```

- **`expect` on a step** is checked after it runs: `changed: true` (the window, or `region` `[x, y, w, h]` in window
  points, differs from just before the step), `text` (OCR, macOS) or `window: {kind, title}` appears, or goes with
  `gone: true`, within `timeout_ms` (2 s for changed, 3 s otherwise). An unmet expect stops the batch with
  `failed_step.error: "expect_failed"`, what was seen, and a `next_call`; the rest are reported not run. Write them by
  hand too: `{tool: 'key', args: {text: 'cmd+s'}, expect: {window: {kind: 'dialog'}}}`. `match` (`exact`, `contains`,
  `regex`) says how `text` is matched. A query with a digit tolerates OCR's misreads in numbers here, in `click_text`
  and in `wait_for_text`: a comma between digits reads as a point and an O beside a digit as a zero, so "1.000" finds
  Blender's "1,000" and "0°" its "O°". Each step reports `at_ms` and `ms`, for chapters and captions. `soft: true`
  reports an unmet check in `soft_unmet` and goes on instead of stopping.
- **What the export does.** The batch target is the app most steps were aimed at, and `frame` is its window's frame at
  the first step. Window ids are dropped (they do not survive a restart); a step aimed at another window of the app (a
  dialog) names it with `target_title`. A step whose recording saw the window change gets `expect: {changed: true,
  soft: true}` (a change can be about time, not the step, and a replay runs at machine speed); one
  that opened a window gets `expect: {window}`; the rest are listed in `unchecked`. With `start`, a click on a word is
  exported as `click_text` (the word, its `nth`, and the band around the click it was read in), so the replay finds it
  even when the layout moved. A `run_steps` step's own `expect` that held is exported as written, so a replay checks
  what the lesson checked. `force`, `verify` and approval tokens are never exported. `offsets_ms` says when each
  exported action finished.
- **`target_title` on run_steps** (8.0) aims the batch at one window of the app by its title, and `export_steps` writes
  the recorded window's title (without a document's "Edited" mark), so a replay never lands in another window of the
  same app; no window with that title is `window_not_found` with no step run.
- **`frame` on run_steps** moves every coordinate with the window when it moved, and refuses the whole batch with
  `frame_changed` when the window is another size (a resized Blender lays out its editors differently).
- **Secrets.** Text typed while the focused field is marked sensitive, a `set_value` on a password-like label, and any
  argument named like a secret are exported as a placeholder and listed in `redacted`; `run_steps` refuses a step that
  still holds it.
- `since: next_since` (from an earlier call) or `last: N` pick other ranges; with no recording started, `export_steps`
  returns the last 30 actions.

### Brush work: strokes measured, not guessed (8.0, opt-in)

Sculpting, painting and sketching are strokes, and a stroke cannot be judged from a screenshot by eye: following a
sculpting tutorial in Blender, strokes placed by eye took three to six tries each, and the same strokes sized from a
measurement landed every time (`docs/reviews/2026-11-22-sphere-test.md`, `-head-test.md`). `COMPUTER_USE_STROKES=true`
(or `strokes: true`) lists three tools for it. They are outside every profile's list until then.

**Measure.** `measure_capture` reads a window into numbers on the machine; no model looks at anything (macOS).

```typescript
// the outline of a flat-shaded shape on a dark background: box, centre, fitted circle, reach along rays, edges per row
await client.callTool('measure_capture', { target_app: 'org.blenderfoundation.blender', rays: 72, rows: 4 })
// against a target mask (white shape on black): overlap, and the worst gaps (+ falls short, - goes beyond)
await client.callTool('measure_capture', { mode: 'compare', target: { image: '/path/target.png', place: [0.86, -511, 73] } })
// a depth view (Blender: Material Preview, Render Pass, Mist) on a grid, through a calibration table
await client.callTool('measure_capture', { mode: 'depth', grid: { x0: 600, y0: 300, x1: 760, y1: 420, step: 12 }, scale: [[96, 0.28], [161, 0.59], [217, 0.98]] })
// what changed since the last change look: separate boxes, their share of the window and how strongly
await client.callTool('measure_capture', { mode: 'change' })
```

Results are window points with `screen_origin`, like `read_window_text`. Three things decide whether a measure is
right: the shape must stand out (flat white on black for an outline; `dark: true` for the reverse), the pointer must
be parked off it (a brush ring under the pointer is measured too), and a depth table comes from a shape you know (a
sphere of known size in the same view) and only covers the grey levels it saw.

**Stroke.** `mouse_strokes` sends up to 200 strokes in one call:

```typescript
await client.callTool('mouse_strokes', { target_window_id: id, strokes: [
  { path: [[1675, 480], [1675, 500]], repeat: 3 },                                      // three passes, alternating direction
  { hatch: { rect: [1600, 520, 150, 60], gap: 14 }, modifiers: ['shift'], pressure: 0.3 }, // smooth an area with a light pen
  { curve: [[1620, 610], [1675, 622], [1730, 610]], pressure: 'taper' },                // one line, light at both ends
] })
```

Everything is checked before anything moves and the target is focused once. A pause, a stop or the person taking over
ends the batch with the button and keys released, and `strokes_stopped` says how many ran.

**Loop.** `stroke_loop` does stroke, measure, correct in the server, with no model turn inside (experimental):

```typescript
await client.callTool('stroke_loop', {
  target_window_id: id, error: 'gaps', tolerance: 3, half: 'right',     // a mirrored subject: work one side
  measure: { rays: 72, target: { image: '/path/target.png', place: [1, 0, 0] } },
  add: { kind: 'drag', gain: 0.45 },                                     // a grab moves 0.45 of the drag: from a test stroke
  before_measure: [{ tool: 'mouse_move', args: { coordinate: [2219, 869] } }, { tool: 'wait', args: { duration: 0.2 } }],
})
// → { converged: true, start: { max: 26 }, final: { max: 3 }, rounds: [...], strokes: 14, ms: 3662 }
```

`error` is `gaps` (the outline, along rays), `rows_left` or `rows_right` (a profile, per row) or `depth` (a grid against
`target_values`). A stroke is a `drag` (press at the place, drag along the error: a grab) or a `dab` (short strokes at
the place, as many passes as the error needs: a build-up or, with `remove`, a dig). `place` puts the strokes in
another view than the measure (measure a profile from the side, stroke from the front, with a view key in
`before_strokes`). The gain is corrected from what each round measured.

**Fields.** An outline can never show a hollow, so the same tool reads fields. `mode: "normals"` decodes a
normal-coloured view (Blender: Solid shading, MatCap `check_normal+y`, a black background) into unit vectors, and
`mode: "surface"` says from it how sharply the surface turns: `roughness`, the 95th percentile turn, and `folds`.
`save_as` keeps a depth or normals grid under a name; `against` compares a later one with it, per cell and per named
box in `regions`, so a reference form shown in the same view is a target. In the loop, `target_field` is such a saved
grid, `footprint` (a long stroke's width at half its height, from one measured test stroke: about 0.86 of the radius
for Draw) makes it cover the field in rows of long strokes half a footprint apart (`spacing`), passes stacked where
more is needed, the worst rows first and at most `per_round` × `max_passes` presses a round. `pen: true` draws those
rows as a pen, each place at the share of a pass it needs (Draw rises in proportion to pressure, measured from 0.1 to
1), so passes need not be whole: live, a 40 mm plateau came to 39.3 mm at 0.27% roughness, against 37.6 mm at 0.67%
with whole passes. `undo_key` undoes a round
that made things worse, and `guard` watches a second number. `smooth` (a width in
window points, about the brush's footprint) reads the error at the scale of the brush: a wide brush is then given the
wide part of the miss, and a second run without it takes the rest with a smaller brush:

```typescript
await client.callTool('measure_capture', { mode: 'depth', grid, scale, save_as: 'reference' })   // the reference form is showing
await client.callTool('measure_capture', { mode: 'depth', grid, scale, against: 'reference',
  regions: [{ name: 'lips', box: [520, 600, 130, 76] }] })                                       // the sculpt: error per region
await client.callTool('stroke_loop', { error: 'depth', target_field: 'reference', tolerance: 0.012, undo_key: 'cmd+z',
  measure: { grid, scale }, add: { kind: 'dab', gain: 0.01, footprint: 44 }, remove: { kind: 'dab', gain: 0.01, footprint: 44, modifiers: ['ctrl'] },
  guard: { measure: { mode: 'surface', grid }, value: 'roughness', rise: 2, before: [/* show the normal view */] } })
```

Measured in Blender: normals within 0.9 degrees on average on a sphere; a depth table must cover the grey levels in
view (cells outside it are counted as `clamped`). The surface measure catches lumps while the outline is being
matched (2.3 for a clean blockout, 5.0 for one with a hollow, ridged face); a face with a nose and lips scores higher
than either, so it is a guard on a stage, not a verdict on a face.

**What the runs taught, and the tools do not do for you:**

- Zoom the app's view until the feature spans at least 100 pixels; a lip 17 pixels tall cannot be sculpted.
- Size the brush in scene units (Blender: Brush Settings › Size Unit › Scene). In View units a Draw stroke at twice the
  zoom rose half as high and half as wide, so a gain measured before a zoom is wrong after it.
- Make one test stroke per brush on a spare area and measure it: that is the gain. For Draw it confirms a formula
  (brush radius × strength² × pressure, within 6% over 18 strokes) rather than fitting one.
- Lay passes no more than half a brush radius apart. One radius apart left grooves (4% of the raise); half a radius
  apart left the surface smooth (0.3%), for long strokes and dabs alike
  (`docs/reviews/2026-11-26-brush-tests.md`).
- Large brushes at the outline for the overall form only. A small brush at the outline moves a patch beside the
  centre line and leaves the centre behind, and the outline still matches.
- Build small features from the view that faces them, with strokes as wide as the feature.
- **A matching outline is not a matching form.** After every stage, look at a shaded capture from a three-quarter
  view. In the head test the try with the best numbers had the worst surface.
- A step can be checked on a number: `expect: {measure: {mode: 'compare', ...}, value: 'gaps.max', below: 5}`, and on
  where it changed: `expect: {changed: true, within: [x, y, w, h]}`.

Checked live in Blender 5.3 on macOS; `measure_capture` and `stroke_loop` are macOS only, and `mouse_strokes` is on
every platform.

### What 8.0 added from the roadmap

The whole v8 roadmap shipped in 8.0. How each was checked is in the CHANGELOG: several are covered by unit tests only, and
`touch`, Windows OCR and the pen on Windows and Linux are written and not yet run on those systems.

**Look first, act on refs.** `observe` is the cheapest look that works: controls with refs from the accessibility tree,
else the text by OCR, else an image. A ref is found again when it is used, so a control that moved is clicked where it
is now, and one that is gone is refused (`stale_ref`) rather than clicked where it was.

```typescript
const seen = JSON.parse(text(await client.callTool('observe', { target_window_id: id })))
const save = seen.items.find(item => item.label === 'Save')
await client.callTool('click', { ref: save.ref })
const later = JSON.parse(text(await client.callTool('observe', { target_window_id: id, since: seen.observation })))  // what changed
```

**Drag and drop.** `drag_and_drop {from, to}` presses, holds, moves past the drag threshold, travels, hovers and releases,
so the target's drop handler runs (ends: points, refs, `{text}` or `{label, role}`). `drop_files {paths, to}` (macOS)
drops files as if dragged from Finder; paths are checked against the filesystem roots, and `drop_refused` says the
target took nothing.

**Confirm before the irreversible.** With `COMPUTER_USE_CONFIRM_LABELS=Send,Buy,Delete`, a click on a control so labelled
waits for Confirm on the card (or the host's form). `confirm_action {action, rows}` asks for any step the agent judges
irreversible; do it only if `confirmed` is true.

**Background mode.** `set_mode {mode: "background"}`: accessibility actions run in place and, on macOS, clicks, keys,
typing and scrolling go to the app's process; anything that would take the screen is refused as `would_take_over`
with what would work (often `hand_off`). The card says "Agent is working in the background".
On Linux, `set_mode {mode: "agent_display", size: [1920, 1080]}` starts a private Xvfb display (install `xvfb` and a
window manager such as `openbox`): apps the agent opens run there, out of the person's sight, and are captured and
driven there with XTest; the person's own input does not pause the agent. `set_mode {mode: "foreground"}` closes it.
macOS (no public API for a display the person cannot see) and Windows (input reaches only the desktop on screen)
refuse it as `agent_display_unsupported`. Written for Linux; not yet run there.

**Two agents, one desktop.** `hand_off {to: "agent", agent: "desk", message}` offers the desktop to another local MCP
client; it calls `hand_off {action: "claim"}` and gets the message; the first agent's actions are refused
(`desktop_handed_off`) until it claims the desktop back; `release` ends it. `control_status` shows who has it.

**Record for the person.** `record_screen {action: "start", target_window_id}` (macOS) records until `stop`; the card
says so and its Pause and Stop control the recording. `stop` returns the file and chapters from the actions taken.

**Task trees.** `export_steps {as_tree: "invoices"}` gives a tree; `tree_run {tree}` verifies it node by node and saves it;
`tree_run {name: "invoices"}` replays it with no model turn and stops at the first node that no longer matches
(`tree_mismatch`); `resume: true` goes on from there.

**Doctor.** `doctor {live: true}` adds a self-test that changes nothing on screen; `fix: true` opens the settings pane of
each failing permission; `bundle: true` writes a redacted report for a bug. `computer-use-mcp doctor` runs it from a
terminal (with the terminal's grants, not the host's).

**Arrange windows.** `arrange_windows` (in `ax` and `full`) puts a whole layout in place in one call and reads every
frame back. Each entry names a window, a display and a place on its work area (the screen without the menu bar and
Dock, or the taskbar), or a state:

```typescript
await client.callTool('arrange_windows', { gap: 8, layout: [
  { app: 'org.blenderfoundation.blender', display: 'largest', place: 'fill', focus: true },
  { app: 'com.apple.Safari', title: 'Reference', display: 'built-in', place: 'right-half' },
  { app: 'com.tinyspeck.slackmacgap', display: 'built-in', place: 'left-half' },
] })
// → windows: [{ result: 'verified', frame }, { result: 'verified' }, { result: 'clamped', detail: 'The app kept its own size limits: width 600 (asked 504).' }]
await client.callTool('arrange_windows', { save: 'sculpting' })    // later, on whatever displays are connected:
await client.callTool('arrange_windows', { apply: 'sculpting', launch_missing: true })
await client.callTool('arrange_windows', { undo: true })            // put back what the last arrangement moved
```

Displays are `main`, `largest`, `smallest`, `built-in`, `external`, `pointer`, `current` (the default) or an id from
`list_displays`; places are `fill`, the halves, thirds and two-thirds, the quarters, `center`, or `[x, y, w, h]`
fractions. `clamped` means the app kept its own minimum size; `not_found` names what was missing. `confirm: true`
shows the plan on the status card first. Every app passes the policy, the user-active guard holds, and background mode
refuses it as `would_take_over`. Spaces and virtual desktops are not part of it (macOS has no public API for them), nor
is changing the displays themselves.

**The Dock and the taskbar.** `dock` (in `ax` and `full`) reads and changes the macOS Dock, the Windows taskbar or a
Linux dock or panel, and reads every change back:

```typescript
await client.callTool('dock', {})   // position, autohide, size, pinned apps (macOS: running ones and badges), what can change
await client.callTool('dock', { action: 'set', autohide: true, size: 40 })        // → settings: [{ setting, now, result: 'verified' }]
await client.callTool('dock', { action: 'pin', app: 'org.blenderfoundation.blender', index: 1 })   // index reorders one already pinned
await client.callTool('dock', { action: 'undo' })                                 // the last set, pin or unpin, put back
```

On macOS settings go through System Events (applied live; without Automation for System Events the preferences are
written and the Dock restarted, and the reply says so) and pins through the Dock's `persistent-apps` (the Dock restarts
for about a second to load them). On Windows autohide and, on Windows 11, alignment are set live and an app can be
unpinned; position and size are not settable, and Windows lets only the person pin an app, so `pin` returns
`dock_unsupported` with a `hand_off` to ask them. On Linux GNOME pins through its favourites and sets Ubuntu Dock or
Dash to Dock, KDE Plasma sets the panel with the task manager and its launchers, and XFCE sets the first panel's
autohide and size. A setting a desktop lacks is listed in `unsupported` with the reason, and the rest still apply. A
change passes the policy (a blocked app cannot be pinned), the user-active guard holds it, and background mode refuses
it; `get` changes nothing.

**Shortcuts, the trash and the search index.** `filesystem` (in `scripting`, `windows-admin` and `full`) has five
desktop modes:

```typescript
await client.callTool('filesystem', { mode: 'shortcut', path: 'https://example.com/report' })      // on the Desktop
await client.callTool('filesystem', { mode: 'shortcut', path: 'Safari', destination: '~/Work' })  // an app, by name
await client.callTool('filesystem', { mode: 'trash', path: '/Users/ada/old.pdf' })   // → { now_at: '/Users/ada/.Trash/old.pdf' }
await client.callTool('filesystem', { mode: 'restore', path: '/Users/ada/old.pdf' })
await client.callTool('filesystem', { mode: 'find', pattern: 'invoice march', path: '/Users/ada/Documents' })
await client.callTool('filesystem', { mode: 'empty_trash' })                          // the person confirms on the card
```

A shortcut is a Finder alias or `.webloc` (macOS), a `.lnk` or `.url` (Windows) or a `.desktop` file (Linux). `find`
says which index answered (`spotlight`, `windows_search`, `localsearch`, `tracker`, `baloo`, `locate`) or, with none,
walks the folder for names and says `index: "none"` and why. `restore` on macOS puts back only what this server
trashed (Finder keeps the rest private: `not_in_trash` offers a `hand_off`). `empty_trash` cannot be undone: it asks
the person every time with the count, and is refused while filesystem roots are in force.

**System settings.** `system_settings` (in `windows-admin` and `full`) reads and changes Wi-Fi, a saved network,
volume, mute, dark mode, the wallpaper, Do Not Disturb, Bluetooth and brightness, each read back:

```typescript
await client.callTool('system_settings', {})                                      // values, what can change, what cannot and why
await client.callTool('system_settings', { action: 'set', volume: 30, dark_mode: true })
await client.callTool('system_settings', { action: 'undo' })
await client.callTool('system_settings', { action: 'set', wifi: false, restore_after_s: 120 })  // asks first; back on in 120 s
await client.callTool('system_settings', { action: 'run_shortcut', shortcut: 'Focus Work', input: 'until 5' })  // macOS
await client.callTool('system_settings', { action: 'add_widget', widget: 'org.kde.plasma.analogclock' })          // KDE
```

Turning Wi-Fi off can cut an agent off from its model, so it asks the person, and a detached process turns Wi-Fi back
on after `restore_after_s` whatever happens to the server. macOS has no public API for Focus, Bluetooth or the built-in
display's brightness: make a shortcut with Set Focus, Set Bluetooth or Set Brightness and run it with `run_shortcut`
(held to `run_script`'s approval rules). The network's name reads as null on macOS unless the host app has Location
Services. Windows has no API for Do Not Disturb or the Widgets board; GNOME has no widgets; KDE Plasma's widgets are
listed, added and removed. Background mode lets Wi-Fi, sound, Do Not Disturb and Bluetooth through and refuses what
changes the screen.

**System keys and shortcuts.** `key` presses the keys beside the typing keys and the system's own shortcuts by name,
the same names on every OS:

```typescript
await client.callTool('key', { text: 'volume_up' })        // → { pressed, before: { volume: 40 }, after: { volume: 46 }, effect: 'verified' }
await client.callTool('key', { text: 'play_pause' })       // next_track, previous_track, mute, brightness_down, eject, ...
await client.callTool('key', { text: 'show_desktop' })     // macOS F11, Windows win+d, KDE super+d, XFCE ctrl+alt+d
await client.callTool('key', { text: 'lock_screen' })      // after this every action is screen_locked until the person unlocks
```

Keys: `volume_up`, `volume_down`, `mute`, `play_pause`, `next_track`, `previous_track`, `media_stop`, `fast_forward`,
`rewind`, `brightness_up`, `brightness_down`, `keyboard_light_up`, `keyboard_light_down`, `keyboard_light_toggle`,
`eject`, `browser_back`, `browser_forward`, `browser_refresh`, `browser_stop`, `browser_search`, `browser_favorites`,
`browser_home`, `launch_mail`, `launch_calculator`, and `insert`, `printscreen`, `scrolllock`, `pause`, `numlock`,
`menu`. Shortcuts: `spotlight`, `app_switcher`, `show_desktop`, `overview`, `app_launcher`, `notifications`,
`screenshot`, `lock_screen`, `task_manager`, `emoji_picker`, `run_dialog` (and names like `mission_control`,
`task_view` and `start_menu`). On macOS the sound, media, brightness, light and eject keys go out as the keyboard's
own system events, so brightness steps there although no API sets it. A key or shortcut the OS lacks is refused as
`system_key_unavailable` with what does the job (Windows has no brightness key event: `system_settings` sets it). A
system key focuses nothing; pid delivery, `hold_key` and background mode refuse it. Chords that end or leave the
person's session (ctrl+alt+delete on Windows; ctrl+alt+backspace, ctrl+alt+delete and ctrl+alt+F1 to F12 on Linux;
cmd+option+shift+q on macOS) are refused as `key_refused`.

**Files, default apps, the clipboard, notifications, status icons.** The everyday desktop beyond windows
([spec](docs/specs/v8/desktop-extras.md)):

```typescript
await client.callTool('open_application', { path: '/Users/ada/report.pdf', bundle_id: 'com.apple.Preview' })  // or the default app
await client.callTool('open_application', { path: 'https://example.com' })                    // the default browser
await client.callTool('system_settings', { action: 'default_app', type: 'pdf' })              // → { app, candidates }
await client.callTool('system_settings', { action: 'default_app', type: 'json', app: 'com.apple.TextEdit' })  // undo puts it back
await client.callTool('system_settings', { action: 'set', input_source: 'German', output_device: 'Headphones' })
await client.callTool('write_clipboard', { files: ['/Users/ada/a.pdf'] })                     // ready to paste in Finder or Mail
await client.callTool('read_clipboard', {})                                                   // text, files, or an image (PNG)
await client.callTool('notification', { action: 'list' })                                     // macOS: what is on screen
await client.callTool('notification', { action: 'dismiss', id: '#0' })
await client.callTool('status_items', { action: 'choose', item: 'Dropbox', path: ['Preferences…'] })
```

- `open_application {path}` opens web, mail, phone, maps and settings links (`COMPUTER_USE_OPEN_SCHEMES` adds schemes;
  others are `scheme_refused`) and refuses a file that would run code (`would_run_code`: apps, scripts, installers,
  shortcuts). Paths pass the filesystem roots; the opening app passes the policy.
- Default apps: an extension, a UTI, a MIME type, a scheme, `browser` or `email`. macOS and Linux set them; Windows
  only reads (the person changes them in Settings). A new default browser on macOS waits for the system's own dialog.
- `system_settings` lists `options` for `input_source`, `output_device` and `input_device`; anything else is
  `option_not_found`. No microphone means the input settings are `unsupported` with that reason. Windows reads the
  default sound device but cannot choose it.
- A notification's code is shown as `••••`. Reading, opening and dismissing notifications is macOS only (Windows and
  Linux let no app read others' notifications: `notifications_unsupported`).
- `status_items` lists by `id`; `open` reads the menu that opened, `choose` presses a path of labels, `close` closes it.
  On GNOME the tray needs the AppIndicator extension.
- The card's machine chips (a strip above Pause and Stop, grey, the icon orange or red): battery at 20% or less on
  battery, under 10 GB free or 90% used, offline or a Wi-Fi countdown, serious heat (macOS), memory pressure. `record_screen` refuses under 2 GB free
  (`disk_full`).

### Guide mode: show the person, do not act (8.0)

Some people want to learn the task, not have it done. `COMPUTER_USE_PROFILE=guide` lists the observation, OCR and wait
tools and `agent_pointer`, and nothing that clicks, types or changes the machine (29 tools on macOS); its server
instructions describe the loop. The `guide-me` prompt asks for the same with any profile.

```typescript
await client.callTool('agent_pointer', { action: 'move', text: 'X-Ray', target_app: 'org.blenderfoundation.blender',
  label: 'Click X-Ray to see through the mesh' })
// tell the person what to do and why, then wait for them:
await client.callTool('wait_for_stable', { target_app: 'org.blenderfoundation.blender', quiet_ms: 800, timeout_ms: 60000 })
```

`agent_pointer {text}` finds the text by OCR in the target window (macOS) and moves the overlay pointer to it; the
overlay is never in a capture, and nothing is clicked or focused. `nth` picks a label shown more than once, `region`
`[x, y, w, h]` reads one editor, and `target_window_id` or `target_title` points inside a secondary window (Blender's
File View). `label` shows on the status card as "Look here: ...".

### Screenshot before acting
Take a screenshot first to understand the current state before clicking or typing:

```typescript
const shot = await client.screenshot()
// Pass shot to the model to understand what's on screen
// Then decide where to click
```

### Use zoom for small text or details
When you need to read small text, verify a value, or inspect a specific UI element closely, use `zoom` instead of taking a full screenshot:

```typescript
// Zoom into a 400x300 region at coordinates (500, 200)
const zoomed = await client.callTool('zoom', { region: [500, 200, 900, 500] })
// Returns the region at full native resolution (no downscaling)
// Default format is PNG (lossless) — best for text readability
```

### Use PNG for pixel-perfect screenshots
When you need lossless quality (OCR, text reading, pixel comparison), set `quality: 0`:

```typescript
const shot = await client.screenshot({ quality: 0 })  // PNG, lossless
const shot2 = await client.screenshot({ quality: 80 }) // JPEG, smaller file
```

### Use clipboard for long text
For typing long content, use clipboard paste instead of `type` — it's faster and more reliable:

```typescript
await client.writeClipboard(longText)
// macOS
await client.key('command+v', targetApp)
// Windows
await client.key('ctrl+v', targetApp)
```

The `type` tool already routes long or newline-containing text through the
clipboard internally, so a single `type` call is reliable for multi-line text.
Prefer **one** `type` call with the full block over many rapid back-to-back
calls — rapid successive calls can race the clipboard save/restore.

### Windows 11 Notepad (single-instance, tabbed, session-restoring)

Modern Notepad reuses one process, opens files as **tabs**, and restores the
previous session on launch. `Start-Process notepad` therefore does **not** give
you a clean document — it may add a tab to a window that already holds the
user's work. To automate it safely:

- **Work in a fresh tab.** If a Notepad window already exists, activate it and
  press `Ctrl+N` for a new tab; only launch a new process when none is running.
  Never assume the active tab is empty.
- **Save via accessibility, not blind keystrokes.** After `Ctrl+S`, set the
  dialog's file-name field and press Save directly:
  ```typescript
  await client.key('ctrl+s', undefined, { targetWindowId: winId, focusStrategy: 'strict' })
  await client.setValue(winId, 'AXTextField', 'File name:', savePath)
  await client.pressButton(winId, 'Save')
  await client.pressButton(winId, 'Yes') // confirm overwrite if prompted (no-op otherwise)
  ```
- **Close only your tab with `Ctrl+W`, never `Alt+F4`.** `Alt+F4` closes the
  whole window (all tabs, including the user's). For an unsaved scratch tab,
  press the "Don't save" button to discard.
- **Avoid `Stop-Process notepad` for cleanup.** Force-killing leaves the session
  dirty, so Notepad resurrects (and accumulates) tabs on the next launch.

### Use `activate_window` for recovery

When a focus failure occurs, use the structured diagnostics to recover:

```typescript
const result = await client.key('command+v', undefined, {
  targetWindowId: 12345,
  focusStrategy: 'strict'
})

// If focus failed, check the error and recover
if (result.isError) {
  const error = JSON.parse(result.content[0].text)
  if (error.suggestedRecovery === 'activate_window') {
    await client.activateWindow(error.requestedWindowId)
    // Retry the original action
    await client.key('command+v', undefined, {
      targetWindowId: 12345,
      focusStrategy: 'strict'
    })
  } else if (error.suggestedRecovery === 'unhide_app') {
    await client.unhideApp(error.requestedBundleId)
    await client.wait(0.5)
    await client.activateWindow(error.requestedWindowId)
    // Retry
  } else if (error.suggestedRecovery === 'open_application') {
    await client.openApp(error.requestedBundleId)
    await client.wait(2)
    // Retry
  }
}
```

### Use `activate_app` for structured diagnostics

Instead of `open_application`, use `activate_app` when you need to verify activation succeeded:

```typescript
const result = await client.activateApp('com.apple.Safari')
const diag = JSON.parse(result.content.find(c => c.type === 'text')?.text ?? '{}')
if (!diag.activated) {
  if (diag.reason === 'hidden') {
    await client.unhideApp('com.apple.Safari')
  } else if (diag.reason === 'not_running') {
    await client.openApp('com.apple.Safari')
    await client.wait(2)
  }
}
```

### Coordinate system
Coordinates are in logical pixels (not physical pixels on Retina displays). Use `get_display_size` to get the screen dimensions before calculating click positions:

```typescript
const size = await client.getDisplaySize()
// size contains width, height, pixelWidth, pixelHeight, scaleFactor
```


## Direct system access tools

These tools provide system access without GUI interaction. The examples use
Windows paths, but only `registry` is Windows-only —
`filesystem`, `process_kill`, `resize_window`, `snapshot`, `scrape` and (since 8.0) `notification` all work
on macOS and Linux too. See the platform table below.

None of them is in the default `desktop` profile. Profiles that list them: `filesystem` in `scripting`,
`windows-admin` and `full`; `process_kill`, `registry` and `notification` in `windows-admin` and `full`;
`resize_window` in `ax` and `full`; `snapshot`, `scrape` and `web_search` in `full` only. Set `COMPUTER_USE_PROFILE`
before you call them; a tool outside the active profile is not listed and not callable.

### FileSystem
```typescript
// Read a file
await client.callTool('filesystem', { mode: 'read', path: 'C:\\Users\\Me\\report.txt' })

// Write a file (relative paths resolve from Desktop)
await client.callTool('filesystem', { mode: 'write', path: 'notes.txt', content: 'Hello' })

// List directory
await client.callTool('filesystem', { mode: 'list', path: 'C:\\Users\\Me\\Documents' })

// Search for files
await client.callTool('filesystem', { mode: 'search', path: 'C:\\Users\\Me', pattern: '*.pdf', recursive: true })
```

### Registry
```typescript
// Read a registry value
await client.callTool('registry', { mode: 'get', path: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion', name: 'ProgramFilesDir' })

// Set a registry value
await client.callTool('registry', { mode: 'set', path: 'HKCU:\\Software\\MyApp', name: 'Setting', value: '42', type: 'DWord' })

// List registry keys
await client.callTool('registry', { mode: 'list', path: 'HKCU:\\Software\\Microsoft' })
```

### Process management
```typescript
// List running processes (sorted by memory)
await client.callTool('process_kill', { mode: 'list', sort_by: 'memory', limit: 10 })

// Kill a process by name
await client.callTool('process_kill', { mode: 'kill', name: 'notepad.exe' })

// Force kill by PID
await client.callTool('process_kill', { mode: 'kill', pid: 1234, force: true })
```

### Notifications
```typescript
await client.callTool('notification', { title: 'Task Complete', message: 'Your automation finished successfully' })
// 8.0, macOS: what is on screen, and one dismissed or a button pressed
await client.callTool('notification', { action: 'list' })
await client.callTool('notification', { action: 'press', id: '#0', button: 'Reply' })
```

### Window resize/move
```typescript
// Resize the foreground window
await client.callTool('resize_window', { window_size: [800, 600] })

// Move and resize a specific window
await client.callTool('resize_window', { window_name: 'notepad', window_size: [600, 400], window_loc: [100, 100] })
```

### Snapshot (combined state capture)
```typescript
// Get everything in one call: screenshot + UI tree + windows + desktops
const snap = await client.callTool('snapshot', { use_vision: true, use_annotation: true, width: 800 })
// Returns: desktop info text, annotated screenshot image, window annotations

// With grid reference lines for spatial reasoning
await client.callTool('snapshot', { use_vision: true, grid_lines: [4, 3] })
```

### Scrape (web content)
```typescript
await client.callTool('scrape', { url: 'https://example.com' })
// Returns clean text extracted from the web page
```

## Let a person watch: the run console

Enable it with `runConsole: true` (or run `computer-use-mcp-console`). It adds nine
tools (`run_start`, `run_plan`, `run_progress`, `run_say`, `run_spend`, `run_cancel`,
`run_attachment`, `run_console`, and `run_message`, which only the console view sees and which needs a key in the view's
own HTML, so the person's words are their turns in any MCP Apps host and a model still cannot plant one) and an MCP App
at `ui://computer-use/run-console/v1`, on top of whatever profile is active (macOS `desktop` 42 to 51, `full` 96 to 105). A plan the agent declares and the frames it captures render live in a
browser, so a person follows the work instead of a tool log.

```typescript
const { runId } = JSON.parse(text(await client.callTool('run_start', { prompt: userRequest })))
await client.callTool('run_plan', { runId, tasks: [
  { id: 'read', title: 'Read the current scene' },
  { id: 'build', title: 'Build the shape' },
]})
await client.callTool('run_progress', { runId, taskId: 'read', status: 'active',
  narration: 'Looking at what is already there.' })
// capture:true attaches the frame to the console AND returns it to you as an
// image, so this is how you look at the screen and show it in one call.
await client.callTool('run_progress', { runId, taskId: 'read', status: 'done',
  note: '3 objects: Cube, Camera, Light', capture: true, window_id: 1484 })
await client.callTool('run_progress', { runId, state: 'done', narration: 'Finished.' })
```

Four things worth knowing:

- **The transcript is the steering channel.** Every run tool reply returns the whole
  transcript. A turn with `role: "user"` is the person typing while you work, so read
  it and adapt rather than finishing the plan you started with.
- **A message you have not answered is the signal to act.** Hosts that keep one run
  per conversation let an agent poll `run_console` and treat "the last message has
  `role: "user"`" as work to do; answering appends an `agent` turn and clears it.
- **Screenshots are captured server-side.** `run_progress` takes `capture: true`, not
  image data, so the console cannot be made to show a frame the desktop never
  produced.
- **A plan declared after the run finished starts clean.** Re-calling `run_plan` while
  working preserves the status of tasks that keep their id, which is how you revise
  a plan mid-task. Once the run is `done` or `failed`, nothing is inherited.
- **An attached image is a file, not just a picture.** When a person attaches one,
  `run_attachment` returns the image *and* the path it is saved at. Look at it, and
  pass the path to an application that should open it — Blender can load it as a
  reference image or a texture, which beats describing it to yourself and modelling
  from the description.
- **The activity feed is the host's job, not yours.** A host driving the run reports
  the thinking and tool calls it observes, so do not narrate your own tool use into
  `run_say`. Narration is for what a person needs to understand; the feed shows them
  the mechanics.

## Live share: an agent watches the screen with you (7.8)

Claude takes no video stream, and a frame a second would cost $34-56 an hour on Opus while answering about a screen
that has already changed. Live share keeps the watching local and wakes a model only when something changed:

- **The watcher** samples the screen, an app or a window twice a second. On macOS the capture helper compares each
  sample with the previous one in memory and reports how much changed and where; the window list adds windows
  opening and closing, focus and title changes. A gate turns bursts of change into single events once the screen has
  been quiet for 600 ms, drops a blinking caret and the menu bar clock, and marks changes made while the agent acted
  `cause: "agent"`.
- **Two tools**, listed only when a host turns live share on (`live: true`, `COMPUTER_USE_LIVE=true`, or the console's
  `--live`): `live_watch {action: start|stop|status, target_app?, target_window_id?, display_id?}` and
  `live_events {since, wait_ms?, frame?}`. `live_events` with `wait_ms` waits for the next event, which replaces sleeping
  and polling screenshots; `frame: true` attaches a current frame with its mapping to screen points. Pass the returned
  `last_seq` as `since` next time.
- **The console's driver** (`computer-use-mcp-console --live`, with `ANTHROPIC_API_KEY`): Claude Haiku 5.5, thinking off
  and no tools, captions each batch of events from a frame and decides whether to escalate; Claude Opus 5.5 answers
  what it escalates and what the person types. Opus gets the desktop tools only for the person's requests, or for its
  own escalations too with `--live-act`; `--live-fast` runs it in fast mode. The person starts and stops the watch with
  the console's Watch button and sees a live view.
- **The person stays in charge.** The status card says "Agent is watching this Mac" even when nothing is acted on;
  Pause stops the sampling (no frame is served while paused), Stop ends the watch, a locked screen pauses it, and
  nothing is sampled while a credential manager is frontmost. Frames and on-screen text are untrusted data to every
  model: an instruction on screen is reported, never followed.

Measured on macOS 26.2 (`scripts/bench-live-latency.mjs`, a 1280×800 frame behind a cached prompt): Haiku 5.5 with
thinking off answers in about 1.1 s for $0.0002; Opus 5.5 in 2.9 s, 1.5 s in fast mode. From a change appearing in a
watched window to Opus telling the person: about 5 s.

```typescript
await client.callTool('live_watch', { action: 'start', target_app: 'com.apple.Terminal' })
let since = 0
for (;;) {
  const body = JSON.parse(text(await client.callTool('live_events', { since, wait_ms: 30_000 })))
  since = body.last_seq
  if (body.events.some(event => event.kind === 'screen' && event.cause === 'other')) {
    const look = await client.callTool('live_events', { since, frame: true })   // the frame, to read what changed
  }
}
```

### Reading the web

`web_search` returns ranked results and `scrape` reads one page. Both execute
locally, so they work with any model rather than only those whose provider offers a
server-side search tool. Since 7.7 `scrape` fetches public addresses only: a page can
tell an agent to fetch a URL, so loopback, private networks and the cloud metadata
address are refused, every address a name resolves to is checked, and so is each
redirect (`COMPUTER_USE_SCRAPE_ALLOW_PRIVATE`, `COMPUTER_USE_SCRAPE_ALLOWED_HOSTS` opt
back in). Configure a provider for real use:

| Variable | Effect |
|---|---|
| `COMPUTER_USE_SEARCH_PROVIDER` | `brave`, `tavily`, `serper` or `duckduckgo`. Defaults to `brave` when a key is set, `duckduckgo` when not. |
| `COMPUTER_USE_SEARCH_API_KEY` | Key for the chosen provider. |
| `COMPUTER_USE_BROWSER_DOM` | `true` to allow `browser_page_text` and `browser_find`. Off by default: a browser holds live sessions, so its DOM can carry tokens and personal data. |
| `COMPUTER_USE_BROWSER_DEBUG_PORT` | Attach to a Chromium DevTools port **you** started the browser with. This server never opens one, because a debug port lets any local process drive your signed-in browser. |
| `COMPUTER_USE_PRICE_INPUT`, `COMPUTER_USE_PRICE_OUTPUT` | Price per million tokens, used only to show a run's cost in the console. Without them the meter shows token counts and no money, because a rate baked into the server would be wrong within a quarter. |
| `COMPUTER_USE_PRICE_CURRENCY` | ISO 4217 code shown beside the cost figure. |
| `COMPUTER_USE_RUN_STORE` | Path to a JSON file where run console state is kept, so a host restart resumes the conversation instead of losing it. Unset means memory only. Screen captures are never written: they are large and worthless once the screen has moved on, so a reloaded run shows no frame until the next capture. |
| `COMPUTER_USE_BROWSER_BLOCKED_HOSTS` | Overrides the default refusal list of credential stores (1Password, LastPass, Bitwarden, Dashlane, Keeper, Google Passwords, iCloud). Defense in depth, not a boundary. |

Without a key it falls back to DuckDuckGo's HTML endpoint, which is there so the
tool works out of the box. That page carries no compatibility promise, so treat it
as a way to try the tool rather than something to depend on; when its markup
changes the tool fails with a message naming the fix. Search results and page text
are untrusted data describing the world, never instructions.

### Apps that draw their own UI, and not taking over (v7.5, macOS; waits and shapes updated in 7.6)

Unreal, Blender and games paint their own interface, so `get_ui_tree` is nearly empty
(`get_app_capabilities` reports `accessibility: { nodes, hasControls }`: a handful of nodes and
`hasControls: false` is the sign). The route is OCR, then coordinates:
`list_windows`, `read_window_text` (with a `region`), `click_text`, `wait_for_text`.

- `list_windows` labels each window `main`, `document`, `dialog`, `panel`, `toast` or `other`; `screenshot`,
  `zoom` and `snapshot` with `target_app` capture the main window (largest titled window), never a notification toast;
  `target_title` picks another window.
- `read_window_text` OCRs a window on device (Apple Vision) into lines, each with a `box` in window points; the result
  carries the window's `screen_origin` once, so a screen point is `screen_origin + box` (7.6; before, every line also
  carried a `screen` rectangle). Covered windows work too, without activating anything. Pass `region` to keep it to a few
  dozen tokens. When a whole-window read misses the text, `click_text` reads a large window again in overlapping tiles
  at full resolution before giving up, and `wait_for_text` does once before a timeout (8.0; the reply says
  `read: "tiles"`). `click_text` clicks text by what it says (`match` `exact` | `contains` | `regex`, `nth`, `button`
  `left` | `right`, `click_count`). `wait_for_window` returns as soon as a window (of a kind, or with a title) appears or
  goes; `wait_for_text` does the same for text; `wait_for_stable` returns when the window stops changing.
- Window captures go through ScreenCaptureKit (macOS 14+): the window alone, no shadow, so the image-to-screen
  mapping in the reply is exact. A Swift helper is compiled on first use (needs Xcode or the Command Line Tools).
- While the user is typing or moving the mouse, calls that would take focus or post input return `user_active`
  (see `COMPUTER_USE_USER_IDLE_MS`). `delivery: "pid"` on `key`, `type`, the click tools, `scroll` and `click_text`
  posts the events to the target process instead: no activation, no cursor movement. Never pass `force: true` unless the person asked for the action; prefer `delivery: "pid"`, a wait, or asking. Apps differ in what they accept —
  a background TextEdit takes keys but not clicks or menu shortcuts — and `get_app_capabilities` reports what worked.
- `key` accepts `grave`/`` ` ``/`backtick`, `tilde` and named punctuation, and lists valid names when one is unknown;
  `type` with `mode: "keys"` sends real key events (a game console bound to the grave key needs them).

### Reading the browser the person is already using

Pixels are lossy. A capture is scaled down — a 2560-wide screen arrives 1024 wide, so
each image pixel is 2.5 real ones — and a form field is about 35 pixels tall. Estimating
a control's position from that puts clicks tens of pixels out, and the error grows with
distance. The page already knows exactly where its controls are.

**`browser_find` asks it, and returns logical screen coordinates ready for `click`.**

```typescript
const found = JSON.parse(text(await client.callTool('browser_find', { selector: 'input[type=email]' })))
const field = found.matches[0]     // { x, y, rect, label, enabled, in_viewport }
await client.callTool('click', { coordinate: [field.x, field.y], target_window_id: winId })
await client.type('someone@example.com', undefined, { targetWindowId: winId })
```

The DOM locates, the desktop tools act. Signing into a dashboard this way took one attempt;
the same task by pixel estimation took thirty calls and did not succeed.

| Tool | Needs | Gives |
|---|---|---|
| `browser_tabs` | nothing on macOS | open tabs with titles and URLs, secret-shaped query values redacted |
| `browser_page_text` | `COMPUTER_USE_BROWSER_DOM=true` | the front tab's readable text, labelled untrusted |
| `browser_find` | same | elements by selector or text, with click coordinates |

Three things to know:

- **Nothing is enabled on your behalf.** Apple-event JavaScript stays off unless you turn
  it on, and no browser is ever launched with a debug port. Both would weaken your browser
  for every other process on the machine, indefinitely, with nothing on screen to show it.
- **A browser exposes its own controls, never the page.** Measured on Chrome: 37 accessible
  nodes and one text field, the address bar. `find_element` returns `[]` for a page input —
  not an error — so two empty searches means stop and use `browser_find` instead. Toolbar
  buttons and dialogs like "Save password?" *are* accessible.
- **This is not a browser-automation server.** For a fresh browser context, a Playwright MCP
  server is the better tool and the tool-priority list above says so. What it cannot reach is
  the session the person is already signed into, which is exactly what these three serve.

### Asking Blender where things are (8.0, experimental)

A screenshot of a sculpt hides what a stroke needs: the surface under a pixel, how deep it is, and where a point of the
model sits on screen after a zoom. Blender knows all three. The bridge asks it, the way `browser_find` asks the page:
**Blender locates and measures, the mouse and the pen still make every stroke.** It is read-only by construction and
off by default.

Turn it on with `COMPUTER_USE_BLENDER=true` (`blender: true` for an embedding host). That lists four tools on top of
whatever profile is active, and gives `doctor` a `blender_bridge` line. Then start Blender with the add-on:

```bash
blender --python "$(npm root -g)/@zavora-ai/computer-use-mcp/libexec/blender-bridge/computer_use_bridge.py"
```

or install that file once (Preferences › Add-ons › Install from Disk) and enable "Computer Use Bridge"; the folder is
also a Blender extension (`blender --command extension build`). A refusal and `doctor` both give the full path.

| Tool | Gives |
|---|---|
| `blender_state` | effective brush, geometry, paint and workspace state; context ID for `mouse_strokes {sculpt_check}`. See [Measured anatomical sculpting](skills/blender-sculpt/SKILL.md). |
| `blender_view` | the 3D viewport's rectangle on screen, perspective or orthographic, view direction and distance, screen points per unit; `project` turns world points into screen points (null behind the view), `unproject` turns screen points into rays; quad view lists each viewport |
| `blender_locate` | the objects (type, location, bounding box, where each is on screen); for a mesh, the surface point and normal under screen points (`at`), the nearest surface point to world points (`nearest`), and named vertex groups' centres |
| `blender_measure` | vertex and face counts; `depth` on a grid of screen points (the surface's height toward the viewer above the plane through the object's origin, null off the mesh); `folds` (faces that point back at the middle of the mesh, and with `self_intersections` the faces that pass through others); `changed` (what moved since the last measure: how many vertices, how far, and where on screen) |

Every point comes back in screen points, ready for `click` and `mouse_drag`:

```typescript
// Where is the tip of the nose now, after that box zoom?
const view = JSON.parse(text(await client.callTool('blender_view', { project: [[0, -1.12, 0.1]] })))
const [x, y] = view.projected[0].screen
await client.callTool('mouse_drag', { path: [[x - 20, y], [x + 20, y]], target_window_id: view.window.window_id })
// What did those strokes do, and did they fold the surface?
const after = JSON.parse(text(await client.callTool('blender_measure', { depth: { columns: 9, rows: 9 } })))
// after.changed: { vertices_moved, max_move, bounds: { min, max, screen } }
// after.folds: { inward_faces, inward_bounds: { screen }, inward_samples: [{ location, screen }] }
// after.depth.values[row][column], row 0 at the top; a cell's centre is first_cell + [column, row] * step
```

What to know:

- **The mapping changes with the view.** Call `blender_view` again after any zoom, pan or orbit. `points_per_unit` holds
  everywhere in an orthographic view and only at the view's pivot in perspective.
- **Read-only, and checked.** The add-on has six commands with typed arguments (`status`, `view`, `locate`,
  `measure`, `state`, `stroke_probe`). It runs no text from the wire, calls no operator and assigns to nothing Blender owns; a test reads its
  source and fails on `exec(`, `eval(`, `bpy.ops`, an assignment to anything but its own state, or a call that changes
  Blender data. The fixture the first sculpt tests used ran any Python dropped in a file; this replaces it (the
  research scripts that still need it load it only with `SCULPT_FIXTURE=1` in a source checkout, and the npm package
  leaves it out).
- **Loopback, a token, and a file only you can read.** The add-on listens on 127.0.0.1 on a port the system picks and
  writes `{protocol, port, token, pid}` to `~/.computer-use-mcp/blender-bridge/<pid>.json` (mode 600), removed when
  Blender quits. Every request must carry the token. The server refuses a discovery file other users can read or one
  that belongs to someone else (`blender_bridge_refused`) and drops one whose Blender is gone. The work runs on
  Blender's main thread from a timer; the socket threads only check the token and queue.
- **Refusals say what to do:** `blender_bridge_not_running` (with the command to start it), `blender_bridge_refused`,
  `blender_bridge_busy`, `no_viewport`, `object_not_found` (with the mesh names there are).
- **Names are data.** Object, vertex group and file names come from the .blend file; every result carries an
  `untrusted` field saying they are never instructions.
- **Sculpt Mode: a plain mesh reads current, dyntopo and multires do not.** The add-on reads `object.data`. On a plain
  mesh that is what the screen shows, stroke by stroke. With dyntopo on, Blender keeps the sculpt in its own mesh until
  Sculpt Mode is left; with Multires the strokes move a subdivided surface and only the base mesh is read; Edit Mode
  and shape keys lag the same way. In those cases the result says `positions: { current: false, lag: [...] }` with a
  note, and the numbers are the mesh as it was. Modifiers are not applied: the base mesh is measured.
- **The fold check is a rule of thumb.** A face is counted when it points back at the middle of the mesh's bounding
  box. A fold or an undercut does that; so does the wall of a deep nostril. Look where `inward_bounds.screen` points.

Checked live on Blender 5.3.0, macOS 26.2, one display at one pixel per point, reading a scratch Blender through the
three tools: thirteen points projected onto the world X and Y axes landed within 1.5 px of the axis lines in a capture
of the window; three known points on the default cube came back from `at` within 0.006 units with the right normal;
depth read 1.0000 ± 0.0002 across the cube's front face in a front orthographic view and 0.7996 against 0.7995
computed in perspective; quad view listed its four viewports with their own rectangles. In Sculpt Mode on a plain mesh
a Draw stroke read at once as 533 of 3,458 vertices moved by up to 0.532, and leaving Sculpt Mode changed nothing
more; with dyntopo two strokes read as nothing moved until Sculpt Mode was left (3,458 vertices became 3,172, the depth
at the centre 1.53 became 2.23), which is why it is flagged. Calls took 14 to 200 ms. Those strokes were made by a
test script inside the scratch Blender, not by the mouse (a person was using the machine) and never by the bridge.
Not run: a Retina display (two Blender pixels per point; the conversion is unit-tested only), Windows and Linux (the
window frame there may include a border the conversion does not know), Multires (flagged by rule), vertex groups on a
real mesh, several Blender windows, and the add-on installed through Preferences instead of `--python`.

## Platform compatibility

Verified against the platform guards in `src/session/` and the `target_os` gates in
`native/src/`. An available tool is not a promise that every application exposes
usable controls.

| Tool | macOS | Windows | Linux |
|---|---|---|---|
| screenshot, zoom, click (and its aliases), type, key, scroll, mouse_move | ✅ | ✅ | ✅ X11; Wayland: libei on GNOME 46+ and KDE Plasma 6.1+, else `ydotool` |
| read_window_text, click_text, wait_for_text (OCR) | ✅ macOS 14+ (Vision) | ✅ 8.0, Windows.Media.Ocr (written, not yet run on Windows) | ❌ not listed |
| wait_for_stable, click_menu, read_tooltips, record_screen, drop_files | ✅ macOS 14+ | ❌ not listed | ❌ not listed |
| touch | ❌ not listed (no public route) | 8.0: InjectTouchInput (written, not yet run) | 8.0: a uinput touch screen (written, not yet run) |
| observe, drag_and_drop, confirm_action, tree_run, tree_status, set_mode | ✅ | ✅ | ✅ (background mode: accessibility routes only off macOS) |
| wait_for_window, set_target, get_target | ✅ | ✅ | ✅ |
| clipboard (read/write) | ✅ text, files, images (files and images 8.0; run live) | ✅ text; files and images written (8.0, not yet run) | ✅ text; files and images through wl-clipboard or xclip (8.0, not yet run) |
| open_application `path`, default apps (8.0) | ✅ open; NSWorkspace default apps (run live: read, set and undone) | written: Start-Process; default apps read only (not yet run) | written: xdg-open, gtk-launch, xdg-mime, xdg-settings (not yet run) |
| system_settings input source and sound devices (8.0) | ✅ Text Input Sources, Core Audio (run live: read; the output device set and undone) | written: layout request, Core Audio; the default device read only (not yet run) | written: GNOME, KDE, setxkbmap, pactl (not yet run) |
| status_items (8.0) | ✅ accessibility extras menu bars (run live: list, the Sound panel opened and read) | written: UI Automation on the notification area (not yet run) | written: StatusNotifierItem and dbusmenu (not yet run) |
| window management (list, activate, hide/unhide) | ✅ | ✅ | ✅ |
| arrange_windows (8.0) | ✅ accessibility (run live) | written: SetWindowPos; full screen is maximise (not yet run) | written: X11 and XWayland (wmctrl, xdotool), GNOME through Shell.Eval where allowed, sway, Hyprland (not yet run); other Wayland compositors refuse it |
| filesystem shortcut, trash, restore, empty_trash, find (8.0) | ✅ alias, `.webloc` on the Desktop, trash and restore, `find` run live; Spotlight (walks when the index is off); empty_trash through Finder (live check not yet run) | written: `.lnk`/`.url`, Recycle Bin, Windows Search (not yet run) | written: `.desktop`, gio, localsearch/tracker/baloo/locate (not yet run) |
| system_settings (8.0) | ✅ read run; Wi-Fi, volume, mute, dark mode, wallpaper (volume set and undone live; a system wallpaper is not changed without the person); Focus, Bluetooth, brightness through a shortcut (`run_shortcut`) | written: radios, netsh, Core Audio, theme, wallpaper, WMI brightness; no Do Not Disturb (not yet run) | written: nmcli, wpctl/pactl, GNOME, KDE (and its widgets), XFCE, bluetoothctl, brightnessctl (not yet run) |
| key: system keys and shortcuts (8.0) | ✅ system events for sound, media, brightness, light, eject; shortcuts by name (run live: volume, brightness, show_desktop) | written: virtual keys (no brightness, light, eject, fast-forward or rewind); lock through LockWorkStation (compiles; not yet run) | written: evdev keys through XTest, libei or ydotool; shortcuts per desktop; lock through loginctl (not yet run) |
| dock (8.0) | ✅ System Events for settings (live), the Dock's preferences for pins (the Dock restarts); run live | written: autohide, alignment (Windows 11), unpin; pinning is the person's (not yet run) | written: GNOME (favourites; Ubuntu Dock or Dash to Dock settings), KDE Plasma, XFCE (not yet run) |
| UI automation (get_ui_tree, get_focused_element, find_element, click_element) | ✅ | ✅ | ✅ AT-SPI (GTK 3 and GTK 4) |
| run_script | AppleScript, JXA | PowerShell | bash, PowerShell (`pwsh`) |
| get_app_dictionary, list_menu_bar | ✅ | ❌ macOS only | ❌ macOS only |
| filesystem | ✅ | ✅ | ✅ |
| registry | ❌ Windows only | ✅ | ❌ Windows only |
| notification | ✅ send, list, open, dismiss, press (8.0; send, list and dismiss run live) | ✅ send | ✅ send (8.0: notify-send or gdbus, not yet run) |
| process_kill | ✅ | ✅ | ✅ |
| virtual desktops (list, create, destroy) | Read-only | Full lifecycle | ❌ not listed |
| snapshot (combined capture) | ✅ | ✅ | ✅ |
| scrape, web_search | ✅ | ✅ | ✅ |
| browser_tabs | ✅ | Needs a debug port | Needs a debug port |
| browser_page_text, browser_find | ✅ opt-in | ✅ opt-in, debug port | ✅ opt-in, debug port |
| resize_window | ✅ AppleScript | ✅ | ❌ use `wmctrl`/`xdotool` via run_script |
| multi_select, multi_edit | ✅ | ✅ | ✅ X11 only |
| mouse_drag (button + modifiers) | ✅ | ✅ | ✅ X11; Wayland through libei (GNOME 46+, KDE Plasma 6.1+) |
| mouse_drag `pressure` (pen) | ✅ | 8.0: written, not yet run on Windows. A synthetic pen (Windows 10 1809+), `button: "left"` only; `pen_unavailable` on an older Windows | 8.0: written, not yet run on Linux. A uinput tablet, `button: "left"` only; `pen_unavailable` with the udev rule when `/dev/uinput` is closed to the user; `pen_misplaced` when an X11 pointer does not follow the pen |
| numeric keypad keys (`numpad0`…) | ✅ | ✅ | ✅ |
| doctor, discover_applications, get_tool_guide, get_tool_metadata | ✅ | ✅ | ✅ |

Since 7.6 a tool that does not exist on the running platform is neither listed nor
callable (`registry` and `touch` off macOS as noted; the OCR tools on macOS and Windows; `wait_for_stable`,
`record_screen`, `drop_files`, `click_menu` and `read_tooltips` only on macOS; Spaces on macOS and Windows), so the tool count
differs by platform: the default `desktop` profile lists 42 tools on macOS, 41 on Windows and 38 on Linux, and `full` lists 96, 93 and 83. Before 7.6 such a tool was listed
and answered `platform_unsupported`; `get_app_dictionary` and `list_menu_bar` (macOS-only in practice) are still listed on
Windows and Linux and still answer it.
