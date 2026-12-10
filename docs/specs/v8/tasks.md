# v8 tasks

From [`roadmap.md`](roadmap.md), which takes its user evidence from
[`docs/reviews/2026-10-25-computer-use-gaps.md`](../../reviews/2026-10-25-computer-use-gaps.md). James picked the
nine features on 2026-10-25. The order changed on 2026-11-22
([v8 release plan](../../reviews/2026-11-22-v8-release-plan.md)): record and replay, guide mode and the sign-in
hand-off came first because following a Blender tutorial showed they matter most. On 2026-12-06 the rest of the
roadmap, first planned for 8.1 and 8.2, moved into 8.0 as well ("no 8.1, everything under 8"); the
[review and release path](../../reviews/2026-12-06-v8-review-and-release-path.md) has the earlier plan. The 7.8.1 Blender
input fixes were never published on their own and ship in 8.0.0.

Status: `todo` → `in progress` → `done` (change + test green) → `blocked` / `needs hardware`. "Live" names where a
change was run against a real desktop; everything else is unit-tested against mock natives.

## 8.0: built

| # | Task | Status | Live | Where |
|---|---|---|---|---|
| P2 | Record and replay: `export_steps`, `expect` on each `run_steps` step, `frame`, soft checks, step times, a batch `target_title` | done (first half of P2: no frozen or hashed task tree) | macOS (Calculator, TextEdit, Blender 5.3) | `src/session/step-journal.ts`, `src/session.ts` |
| P3 | Replay without model turns, stopping at the first unmet check | done | macOS | `src/session.ts` (`runSteps`) |
| G | Guide mode: `guide` profile, `guide-me` prompt, `agent_pointer {text, label, nth, region}` | done | macOS (`agent_pointer {text}`) | `src/tool-catalog.ts`, `src/prompts.ts` |
| H1 | Hand-off to the person: `sign_in_required` on sign-in and verification screens by default, `hand_off {message, wait_ms, done_when, text, target_app, action}`, `handed_off` | done (built as named here, not as the roadmap's `waiting_for_person`); the elicitation fallback with no card is done too | macOS (a sign-in page in Safari) | `src/session/auth-wall.ts`, `src/session/operator-control.ts` |
| Q | `ask_person` and the end-of-work card; `waiting_for_answer` while a question shows; the card gives the keyboard back | done | macOS | `src/session/ask-card.ts`, `libexec/*-status-card.*` |
| I | Input: modifiers as keys, `hold_keys`, `key_presses`, pen pressure (macOS; Windows and Linux written), keypad, pointer in captures, `hold_key` down/up, the card moves aside, `mouse_move {path}`, glide, scroll direction | done | macOS (Blender 5.3, TextEdit, Safari) | `native/src/`, `src/session/input-handlers.ts` |
| A5 | Untrusted-data label on screen-derived text, a note on images | done | — | `src/session/untrusted.ts` |
| X1..X4 | The full `doctor`: groups, links and safe `fix`; console owner, Secure Input, CLT, Stage Manager, displays, Windows integrity and RDP, Linux session and sandbox, the session; `live` self-test; `bundle`; `computer-use-mcp doctor`; macOS 27.3 grant advice and `possible_cause` | done (not run on 27.3, Windows or Linux; the live self-test leaves input to the live script) | macOS 26.2 (from a terminal: named the other account holding the screen) | `src/session/doctor.ts`, `src/session/doctor-extra.ts`, `src/launch.ts` |
| H2, H3 | The desktop handed between local agents (`hand_off {to: "agent"}`, `claim`, `release`, `desktop_handed_off`); `control_status` reports it, the session and the lock holder | done | macOS (two servers, one TextEdit) | `src/session/agent-handoff.ts` |
| A6 | Published replay benchmark | partial (three macOS tasks, `docs/EFFICIENCY.md`) | macOS | `scripts/bench-replay.mjs` |
| S | Brush work (opt-in): `mouse_strokes`, `measure_capture`, `stroke_loop` | done, experimental | macOS (Blender 5.3) | `src/session/stroke-loop.ts`, `measure-handlers.ts` |
| B | Blender bridge (opt-in, read-only): `blender_view`, `blender_locate`, `blender_measure`, `blender_state`; checked strokes `sculpt_check`, `sculpt_context`, `stroke_loop {blender_depth}` | done, experimental | macOS (Blender 5.3) | `libexec/blender-bridge`, `src/session/blender-handlers.ts` |
| M | MCP SDK 2.4: advisories closed (input-element and body limits), skills over MCP, no task for `wait`, one version source, audit identity, run console user turns in any Apps host | done | macOS (stdio skills, HTTP 413) | `src/server.ts`, `src/registry/registry.ts`, `src/skills.ts` |
| O | OCR reads again in tiles before giving up | done | — | `src/session/agent-desktop-handlers.ts` |
| K | Linux keeps the display awake | written, compiles; not run on Linux | — | `native/src/session_state.rs` |
| A1..A3 | `observe`, element and text refs, `stale_ref`, `since`; a ref clicks the visible part of its control | done | macOS (TextEdit) | `src/session/observe.ts` |
| A4 | OCR on Windows (Windows.Media.Ocr) in `read_window_text`, `click_text`, `wait_for_text` | done; written, not run on Windows | — | `src/session/windows-ocr.ts`, `libexec/windows-ocr.ps1` |
| B1, B2 | Background mode: `COMPUTER_USE_MODE`, `set_mode`, routes (accessibility in place, pid input on macOS), `would_take_over` | done | macOS (typed into TextEdit behind Finder; Finder stayed in front) | `src/session/background-mode.ts` |
| B3 | An agent display: `set_mode {mode: "agent_display"}`; Linux Xvfb with XTest input; macOS and Windows refused by name with the reason | done; written, not run on Linux | — | `src/session/agent-display.ts`, `native/src/linux_ei.rs` |
| C1..C3 | `confirm_action`, label confirmations (`COMPUTER_USE_CONFIRM_LABELS`), the confirmation on the card | done | — | `src/session/confirm.ts` |
| D1, D2 | `drag_and_drop`; `drop_files` (macOS drag source) | done | macOS (`drop_files` copied a file into a Finder folder; `drag_and_drop` in an app not run) | `src/session/input-handlers.ts`, `src/session/drag-source.ts`, `libexec/macos-drag-source.swift` |
| T1, T2 | `touch` (Windows InjectTouchInput, Linux uinput); touch in `get_app_capabilities` | done; written, not run on Windows or Linux | — | `native/src/touch.rs` |
| P1, P4 | Task trees: `tree_run`, `tree_status`, checkpoints, `for_each`, `approve`, `export_steps {as_tree}` | done | macOS (TextEdit: verified, then replayed) | `src/session/task-tree.ts` |
| R1..R3 | `record_screen`: card, pause and stop, credential managers left out, retention, chapters | done | macOS 26.2 (a TextEdit window: H.264 672x438, a chapter) | `src/session/screen-recorder.ts`, `libexec/macos-recorder.swift` |
| — | From the fish run: `click_menu`, `type {check}`, glide per target, `read_tooltips` | done | — | `src/session/agent-desktop-handlers.ts` |
| 21a | Password fields painted black in captures and OCR reads (macOS) | done | macOS (Safari: the field reads 0 brightness, 247 with masking off) | `libexec/macos-agent-helper.swift` |
| 18a | Replay detour pruning and `pace: "recorded"` | done | — | `src/session/step-journal.ts` |
| 29 | `COMPUTER_USE_POINTER_CAPTURABLE` | done; not run | — | `native/src/overlay.rs` |
| M+ | Request state two minutes and key rotation; `ResourceNotFoundError` | done | — | `src/server.ts`, `src/resources.ts` |

Live checks of the roadmap tools on macOS are in `scripts/live-v8-mac.mjs`: `observe_refs`, `background_mode`,
`record_screen`, `drop_files_finder`, `password_mask`, `tree_replay`, `agent_handoff`, `doctor_live` and, with a person,
`confirm_card`. The script refuses to start unless this account holds the screen. Run on 2026-12-06 at 19:31 (macOS
26.2), once the screen was back: 19 of 19 with `--no-person` after two fixes the run found (a ref to a control larger
than its window, and Safari's password fields, which are `AXTextField` with the secure subrole). A third fix came from
the next run: a call the person's take-over cut short now says `taken_over`. James stopped the live checks at 19:45
before these ran clean: `drag_and_drop_finder` (the drag worked, but the check found a Finder window an earlier run had
left open; fixed), `blender_menu_and_tooltips` (Blender's splash screen took the first key; the check now closes it),
`label_confirmation` and `confirm_card` (a person presses Confirm). Two checks were added on 2026-12-08:
`replay_pacing` (`run_steps {pace: "recorded"}` keeps 1500 ms and 800 ms gaps; without it the steps run back to back)
and `pointer_capturable` (`screencapture` sees the overlay pointer only with `COMPUTER_USE_POINTER_CAPTURABLE=true`, and
the agent's own `zoom` never does).

Run on 2026-12-08 (macOS 26.2): `drag_and_drop_finder`, `blender_menu_and_tooltips` (Add › Mesh › UV Sphere through
`click_menu`, three toolbar tooltips read), `replay_pacing` (gaps 1500 and 801 ms; 15 and 10 ms unpaced),
`pointer_capturable` (8% of the region changed for `screencapture` with the setting, 0% without it and 0% for `zoom`)
and `confirm_card` passed. `label_confirmation` found a bug: moving the mouse to the card's Confirm button counted as a
take-over, which cancelled the click being confirmed and was reported as declined; after a Confirm the click would
also have been refused as `user_active`. Fixed the same day with three regression tests; the live rerun passed on
2026-12-09 (James pressed Confirm on the card, the click went through and the page's button was pressed).

Added on 2026-12-09, at the user's request: `arrange_windows` ([spec](arrange-windows.md), W1 to W3), a layout of
windows across displays in one call with every frame read back, named layouts and undo. macOS sets frames through
accessibility and reads work areas from `NSScreen`; Windows and Linux are written and compiled, not run (R1). Unit: 17
tests in `test/v8.0-arrange.test.mjs`. Live: the `arrange_windows` check in `scripts/live-v8-mac.mjs` passed on
2026-12-09, after a fix it found (minimising was read back before the animation ended).

Added on 2026-12-09, at the user's request: `dock` ([spec](dock-taskbar.md), K1 and K2), the macOS Dock, the Windows
taskbar and a Linux dock or panel read and changed (autohide, position, size, pins), each change read back, with undo.
macOS: System Events for settings, the Dock's preferences for pins, its accessibility tree for running apps and badges;
the reads and the preference script (against a scratch domain) were run on this Mac. Windows (SHAppBarMessage,
TaskbarAl, the shell's Unpin verb; pinning is the person's) and Linux (GNOME, KDE Plasma, XFCE) are written and
compiled, not run (R1). Unit: 15 tests in `test/v8.0-dock.test.mjs`. Live: the `dock` check in
`scripts/live-v8-mac.mjs` passed on 2026-12-09 (autohide and size set and undone, TextEdit pinned second and unpinned).

Added on 2026-12-09, at the user's request ("create shortcuts, empty trash spotlight, wifi, widgets and so on", then
"implement all"): desktop controls ([spec](desktop-controls.md)). `filesystem` gains `shortcut`, `trash`, `restore`,
`empty_trash` (the person confirms) and `find` (the system's index, a walk when there is none); new `system_settings`
reads and changes Wi-Fi, the network, volume, mute, dark mode, the wallpaper, Do Not Disturb, Bluetooth and brightness
with undo, runs a Shortcuts shortcut (macOS) and manages KDE widgets. Run on this Mac without touching the person's
things: an alias, a `.webloc`, trash and restore of a scratch file, `find` (Spotlight is off here, so the walk), the
settings read. Unit: 24 tests in `test/v8.0-desktop-controls.test.mjs`. Live: the `desktop_controls` check in
`scripts/live-v8-mac.mjs` (volume and wallpaper set and undone, a shortcut on the Desktop made and trashed) is written
and passed on 2026-12-09 after two fixes it found (a system wallpaper is never changed without the person; the volume
read has a second route). `empty_trash` and `wifi_off` passed with James confirming on the card (he turned Wi-Fi back
on before the 30 s restore, so the restore turning it on by itself is still to see). Windows and Linux are written and
type-checked, not run (R1).

Added on 2026-12-09, at the user's request ("we also need to incorporate system keys for every os"): system keys and
system shortcuts in `key` ([spec](desktop-controls.md#s4-system-keys)). Thirty keys (sound, media, brightness, the
keyboard light, eject, the browser and launch keys, the PC keys that had no name) and eleven shortcuts by name
(`spotlight`, `show_desktop`, `overview`, `lock_screen` and the rest), each resolved to the platform's own key or
command, refused with what does the job where a platform has none. Unit: 11 tests in `test/v8.0-system-keys.test.mjs`.
The native maps compile for macOS and Windows (Linux reviewed; it cannot be compiled on this Mac). Live: the
`system_keys` check in `scripts/live-v8-mac.mjs` passed on 2026-12-09.

Added on 2026-12-09, at the user's request ("what have we missed out in terms of desktop control?", then the status
card idea: "when battery is low, show the battery meter, when disk is low, show utilisation"): desktop extras
([spec](desktop-extras.md)). The machine on the status card (a strip of calm chips for the battery, the disk, the
network, heat and memory, the same reading in `control_status`, `doctor` and a one-time `machine_alert`, and
`record_screen` refused under 2 GB free); `open_application {path}` with default apps in `system_settings`; the
clipboard with images and files; `notification` on every OS, with list, open, dismiss and press on macOS; the new
`status_items` (`ax`, `full`); the keyboard input source and the sound devices in `system_settings`. Unit: 23 tests in
`test/v8.0-desktop-extras.test.mjs`. The native functions compile for macOS and Windows. Live on macOS: every check
in `scripts/live-v8-mac.mjs` from `desktop_extras_reads` to `card_machine_icons` passed on 2026-12-09, the card's
chips chosen by James on the card. Windows and Linux are written and type-checked, not run (R1).

## 8.0: release runs (after the build)

| # | Task | Status |
|---|---|---|
| R1 | Run the 8.0 surface on Windows 11 and GNOME 46 (UTM, `docs/TESTING-IN-UTM.md`): the input fixes, the card's move-aside, `ask_person` on the WPF and GTK cards, the hand-off, replay with `changed` and `window` checks, guide with coordinates, pens, Linux keep-awake | todo (no VMs yet) |
| R2 | macOS 27.3 on the release candidate (26C60), under Terminal and under Claude Desktop, in four grant states: carried over from 27.2.1; Override System Protections on a fresh grant; Choose Apps with TextEdit At Any Time and Notes not chosen; Safari set to Ask First. In each: the four preflights (`doctor` `accessibility`, `display_capture`, `input_events`), `uname -r` and the product version, where `fix: true` lands; system-wide `click`, `scroll`, `mouse_drag`, `mouse_strokes` and pen in TextEdit; `key` and `type` with `delivery: "pid"`; `set_value`, `click_element`; the same in Notes (expect `accessibility_permission_denied`); `get_focused_element` and the confirm-labels hit test; the sign-in hand-off on a password field; `status_items` and `notification list`; `run_script` to System Events; whether the listen-only tap installs without Input Monitoring; whether the Screen Recording prompt appears; whether a person's click on Allow Until Tomorrow trips `taken_over`. Then fill `docs/releases/v8.0.0.md` with what was seen | todo (the advice, checks and fallbacks for it are in, 2026-12-10, from Apple's notes and developers' reports on the betas) |
| R3 | Version 8.0.0, CHANGELOG date, release notes, the CI fixes (native staging on OIDC, Node "current" pinned off alphas), tag, staged publish of the main and six platform packages, `npx` on three systems | in progress (2026-12-09): 8.0.0 set in the seven packages, the lockfile and `mcp-server.toml`; both CI fixes made (OIDC for the natives, Node 26 for "current"); release notes drafted (`docs/releases/v8.0.0.md`); full suite and lint across `src` pass; the package packs thin (288 files, no binary, no Python cache). Left: the CHANGELOG date, commit and PR, merge, tag, approving the seven staged packages, `npx` on three systems |

## Ideas after 8.2 (not scheduled)

From the roadmap's section [Ideas after 8.2](roadmap.md#ideas-after-82-watching-listening-and-working-beside-the-person),
written up on 2026-11-22. None has a release yet; the "Could start" column is the roadmap's guess.

| # | Spike or idea | Could start | Status | Pass, or accepted when | Tested by |
|---|---|---|---|---|---|
| W-S1 | A kept-open stream with the target app's sound on macOS 26 (YouTube in Safari, 30 min, a second server capturing); on-device transcription delay and accuracy; which DRM videos capture black | With R-S1 | todo | Transcript under 2 s behind, the second server's captures unaffected, DRM behaviour recorded | |
| W-S2 | Watch programs written from five sentences, run on prepared clips | After W0 | todo | Each fires within 500 ms with no model call, none in 10 min of unrelated footage | |
| W-S3 | Capturing iPhone Mirroring and Desk View windows; input to the mirrored phone; a webcam source | After W0 | todo | Each source works or the reason is recorded | |
| W0 | See and hear one app: stream with app sound (macOS, Windows process loopback, Linux PipeWire), on-device speech, sound events, scene cuts, OCR deltas, a 10-minute memory dropped at stop, `speech`/`sound`/`scene`/`text`/`trigger` events, 3×3 storyboards, Listening on the card | With R | todo | The W-S1 talk passes; nothing held after stop | |
| W1 | A skill that searches a recorded video by driving the player (YouTube, Vimeo, QuickTime, VLC shortcuts) | Now | todo | Moment found to within 10 s in four of five talks, at most 20 calls each | |
| W2 | Reflexes: watch program format, helper detectors (pixel probe, region OCR, transcript words, sound classes, scene cuts), an allowed action list through the usual input gates, one line on the card | After W0 | todo | W-S2 passes; Pause stops reflexes | |
| W3 | Watch together: push to talk, spoken replies that lower or pause the video, point and ask from a pointer trail, overlay shapes that follow a region, translated subtitles | After W0 | todo | Drawings never captured, subtitles under 3 s behind, eight of ten "what's that?" answered about the right region | |
| W4 | Share meaning: redaction levels per subscriber, subscribers on the card, watch hand-over with H2, the agent display as a stream in the console | After 8.0 | todo | No redacted field reaches a subscriber in 30 min; Stop ends every subscription | |
| W5 | Any camera is a source: AVFoundation, Media Foundation, V4L2 or PipeWire, opt-in per watch | After W0 | todo | W-S3 sources work with the same detectors and card states | |
| W6 | Learn by watching the person: an opt-in recording on the card, the person's clicks and keys from the event tap, an accessibility hit test (shared with C2), sensitive text replaced | After 8.0 | todo | A 15-step demonstration replays with no model call in four of five runs; no secret in the export | |
| W7 | Several targets per watch, a budget per target, the card listing them | After W2 | todo | Eight video windows, every reflex within 1 s, inside the CPU budget the first test sets | |
| M1 | Two cursors: accessibility writes (B2), a named overlay cursor, stepping aside when the person's pointer comes near | After 8.0 | todo | 50 edits while the person types, their caret never moves; a focus-taking app refused with `would_take_over` | |
| M2 | Accept the next click with one key: a matcher over the person's past routines (W6), outline and ghost text in the overlay, an accept key swallowed only while a suggestion shows | After 8.0 | todo | Shown suggestions right at least 80% of the time; nothing runs without the key | |
| M3 | Result before it happens: a copy of the document rehearsed on the agent display (B3), the result shown over the real window, a refusal for what cannot be copied | After 8.0 | todo | Real document untouched until Confirm; result matches the rehearsal | |
| M4 | Undo for the whole computer: an undo journal beside the step journal, `undo {last \| since}` with an `expect` per inverse, kept file copies, undoable and one-way labels on the card | With C | todo | A 20-action session fully undone where possible; one-way actions listed | |
| M5 | A new face for any app: a panel mapped to A2 refs, per-overlay capture inclusion, redaction that follows moving text | After A2 | todo | The panel fills the real form with values read back; no covered value seen by the receiving side of a share | |
| M6 | Drop anything onto anything: pick-up and drop chords, one mapping call, the mapping confirmed through C | After 8.0 | todo | Eight of ten pairs land with the right fields; Cancel saves nothing | |
| M7 | Where the agent looks: fading outlines for each read, a when-to-show setting, never captured | After 8.0 | todo | Outline within 100 ms of each read; none in a capture | |
| M8 | Apps as MCP servers: trees with variables turned into tools, app version checks, review and signing, P3 repair | After 8.0 | todo | Tools pass on a fresh machine at the same app version and refuse on another; no secret held | |

## Docs with each release

| # | Task | Status |
|---|---|---|
| G1 | AGENTS.md, README, CHANGELOG and the computer-use skill updated for each new tool and setting; tool counts by profile from the catalog test | done for 8.0 |
| G2 | The open questions in the roadmap answered and recorded here | done: 7.8.1 folds into 8.0.0 and the whole roadmap is in 8.0 (2026-12-06); glide stays off by default; public macOS APIs only (no virtual display, no private gestures); agent hand-off to local clients only; recordings kept 7 days; label confirmations off until set |
