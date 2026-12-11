# Changelog

## v8.0.1 (unreleased)

Fixes for `doctor` in 8.0.0 and for macOS 27.2, and the README's line on guide mode.

- **`doctor` answers again in hosts that check results.** 8.0 put `group`, `link` and `auto_fix` on every check, and
  `fix: true` and `bundle: true` add `fixed` and `bundle`, but its output schema allowed none of them. A client that
  checks results against the schema (the MCP TypeScript SDK's does, once it has listed the tools, as every host does)
  refused every `doctor` call with "Structured content does not match the tool's output schema". The schema now
  accepts them, and any field added later, like the other output schemas. They are not listed: listing them put the
  default tool list 385 bytes over its 50,000-byte budget. `computer-use-mcp doctor` in a terminal was not affected,
  and neither were the other nine tools with an output schema.
- **A test lists the tools first, as a host does,** then calls every read-only tool with an output schema through the
  same client, so a result its schema refuses fails CI. The 8.0.0 test called `doctor` without listing the tools, and
  the client had no schema to check against.
- **macOS 27.2: the right settings pane.** The macOS version is read from the kernel's own record
  (`kern.osproductversion`). macOS 27.2.1 runs Darwin 27.2.0, which the Darwin offset read as 28.2, so `doctor` and
  every permission refusal named the 27.3 pane (System & App Protection Override) instead of Device Control and Data
  Access.
- **macOS 27.2: OCR reads lines again.** The helper reads a window at 2x even on a 1x display, for small text. On
  27.2, Vision's accurate recognition of such a capture returns each word on its own (349 items for 51 lines in
  TextEdit, at every Vision revision), so `click_text`, `wait_for_text` and `agent_pointer {text}` missed any phrase of
  more than one word. Words on one row a word space apart are joined into lines again, the space measured against the
  taller box (Vision gives a short word such as "the" a short box); wider gaps stay apart.
- **macOS 27.2: default apps.** `system_settings {action: "default_app"}` reads the default again for a few seconds
  when macOS does not answer in time: on 27.2 a change took 15 s and landed just after the wait, so it was reported as
  failed and could not be undone.
- `scripts/live-v8-mac.mjs` puts its TextEdit and Safari windows on the display before scrolling (TextEdit opened its
  window partly off screen on 27.2) and fails on a refused scroll instead of reading "no movement".
- Checked live on macOS 27.2.1 after an upgrade from 26.2: the native addon, the four Swift helpers and the TypeScript
  build; `doctor --live`; 31 of 35 live checks on the first run, and every failure but one rerun after these fixes. Open:
  pinning an app to the Dock and unpinning it a second later leaves it pinned on 27.2 (the Dock, just restarted, saves
  its old list over the change); unpinning it later works. Then through Claude Code 2.1.345 as the host: `doctor`
  (its report validated, the 27.2 pane named), `policy_status`, `control_status`, `get_tool_guide`, `list_windows`,
  `read_window_text`, `wait_for_text`, a window `screenshot`, `observe` and `type` with `delivery: "pid"`, all answered.
- README: guide mode is "a guide mode, where the agent points and explains and the person does the work".

## v8.0.0 (2026-12-10)

8.0.0 is about handing work to an agent and taking it back. Replay what worked with a check on every step; a guide
mode that points and explains and acts on nothing; the person's turn at sign-in and verification screens; and
questions answered on the status card instead of in the chat. It moves to the MCP TypeScript SDK 2.4 with its security
fixes, serves the bundled skills over MCP, and adds opt-in brush tools and a read-only Blender bridge (experimental).
It also takes in the Blender input fixes first numbered 7.8.1, which were never published on their own (from
[the 2026-11-22 Blender review](docs/reviews/2026-11-22-blender-direct-control.md): driving Blender 5.3 by mouse and
keyboard alone, each change checked against Blender 5.3.0 on macOS 26.2). The whole v8 roadmap is in 8.0 too (there is
no 8.1): looking with `observe` and acting on refs, drag and drop as a person does it and files dropped from Finder,
confirmation before named controls, verified task trees, background mode, the desktop handed between agents, screen
recording the person controls, an agent display on Linux, touch on Windows and Linux, OCR on Windows, and a full doctor.
It also arranges windows across displays in one call and keeps named layouts (`arrange_windows`), and reads and changes
the Dock, the taskbar or a Linux panel, pins included (`dock`), makes desktop shortcuts, trashes, restores and empties the
trash and searches the system's index (`filesystem`), and reads and changes Wi-Fi, sound, dark mode, the wallpaper and
other system settings (`system_settings`), and presses system keys and system shortcuts by name on every OS (`key`).
The status card shows when the battery is low, the disk nearly full, the machine offline, hot or short of memory; a
file or link opens in a chosen app, and default apps, the keyboard input source and the sound devices are read and set;
the clipboard carries images and files; notifications are sent on every OS and, on macOS, read, opened and dismissed;
and menu bar and tray icons are opened and their menus chosen from (`status_items`).
Desktop lists 42 tools on macOS (49,982 bytes) and full 96 (108,590). The record and replay and guide items are the two from
[the 2026-10-25 gaps review](docs/reviews/2026-10-25-computer-use-gaps.md) (P2-11, P2-15) that following a Blender
tutorial showed matter most. The release path and its review are in
[`docs/reviews/2026-12-06-v8-review-and-release-path.md`](docs/reviews/2026-12-06-v8-review-and-release-path.md).

Checked live in Blender 5.3.0 on macOS 26.2, reading the result back from Blender: seven recorded actions (X-ray on and
off, a sculpt stroke and its undo, opening and closing the View menu) exported with an `expect` each and replayed with
every expect met, ending in the state the recording ended in; the click on "View" came back as `click_text` and landed
3 points from the recorded click; an unbound key's `expect: {changed: true}` stopped its batch with the next step not
run; `agent_pointer {text: "View"}` found the header's View, not "ViewLayer", and the card showed its label; `hand_off`
paused input (`handed_off`) and put its message on the card until `done`.

### Added

- **`export_steps`: the actions that worked, as `run_steps` batches to replay.** The session keeps every step-tool
  action that succeeded (the last 300) with the window it was aimed at. `export_steps {action: "start"}` also checks each
  action as it is recorded: the target is captured before and after, a click reads the text under it first, typing
  notes whether the focused field is sensitive, and a window that opens is noted. The export names the app instead of
  window ids, keeps coordinates in the window's frame at the first step, names a dialog by its title, turns a click on a
  word into `click_text`, and gives each step an `expect` from what it did (`changed: true`, or the window that opened);
  steps nothing confirmed are listed in `unchecked`. `force`, `verify` and approval tokens are never exported; secrets
  are replaced by a placeholder that `run_steps` refuses.
- **`expect` on a `run_steps` step.** After the step: the window (or a region) changed, or did not; text appeared or
  went (OCR, macOS); a window appeared or went. An unmet expect stops the batch with `expect_failed`, what was seen and a
  `next_call`, and reports the rest not run, so only the broken step needs re-planning.
- **`frame` on `run_steps`.** Steps recorded in a window's frame move with the window, and a window of another size
  refuses the batch with `frame_changed` before anything runs.
- **Guide mode.** `COMPUTER_USE_PROFILE=guide` lists the observation, OCR and wait tools and `agent_pointer`, and
  nothing that clicks, types or changes the machine (27 tools on macOS, 24 on Windows and Linux), with instructions for
  pointing and explaining. The `guide-me` prompt asks the same of any profile. `agent_pointer {text}` points at a label
  read by OCR (macOS), and `label` shows on the status card as "Look here: ...".
- **Sign-in and verification screens are handed to the person, by default.** Before `type`, `set_value`, `fill_form`,
  `multi_edit`, a paste or a single key, the server looks for a wall: the focused field is protected (a password field)
  or labelled as a code field, the window's title says sign-in or verification, or, in a browser whose page fields are
  not in the accessibility tree, the window's text shows a code prompt or a password field beside a sign-in heading
  (OCR, macOS, kept 3 s per window). On a wall the call is refused with `sign_in_required` and what was seen, and the
  desktop is handed to the person: mutations return `handed_off` and the status card says "Your turn" with what to do,
  until they press Resume. `COMPUTER_USE_AUTH_HANDOFF=off` (or `authHandoff: false` for an embedding host) lifts it for
  an operator whose agent must sign in, such as a test account in a recorded tutorial; no tool argument does.
- **`hand_off`.** The agent asks the person for anything else only they should do (a CAPTCHA, a payment, a consent):
  input pauses with its message on the card, `wait_ms` waits for Resume, and `action: "done"` resumes once the person
  says in the conversation that it is finished (for hosts with no card). It is in every profile, `guide` included.
- **A hand-off ends by itself** (from [the v8 release plan](docs/reviews/2026-11-22-v8-release-plan.md), roadmap H1).
  A sign-in screen the server handed over resumes once its window closes, or moves on to a title (and, in a browser,
  page text) that is no wall; `hand_off {done_when: "window_gone" | "text_gone", text, target_app}` ends when that
  window closes or that text leaves it (text: OCR, macOS). The condition must hold on two polls in a row, and a person's
  own pause is never ended by it. Before, only Resume or `hand_off {action: "done"}` ended one.
- **`ask_person`: questions on the status card, answered there.** The agent asks the person without them switching to
  the chat app: a question, an optional detail, label and value rows, up to six fields (`text`, `longText`, `number`,
  `choice`, `checkbox`) and up to four buttons, the shapes of adk-surface `genui` cards (ADK-Rust 3; it replaced
  adk-ui). The card grows to show it in place of its recent lines, the person answers on it (`answer.json`), and the
  call returns the button and the values read as their types. It waits up to `timeout_ms` (default 5 minutes) and gives
  up on a timeout, on Stop, or when another question is still showing; with no card (Linux without
  `COMPUTER_USE_STATUS_CARD=true`) it says to ask in the conversation. As in genui, a card may not ask for a password, a
  code or a key (`asks_for_secret`: that is `hand_off`'s), and a button may not read like the card's own controls or a
  decision (`looks_like_control`). `finish: true` is the end-of-work card, End session or Keep going: End session stops
  the session by name (`session_finished`, without the emergency latch), lets held keys up, unhides what
  `prepare_display` hid, stops a watch and releases the display; the card turns green and says the work is done. In
  every profile, `guide` included. On macOS the card takes the keyboard only while a text field is showing.
- **`mouse_move` travels a path with no button held.** `path` (2 to 64 points) at about 1 px per ms or over
  `duration_ms`, with `modifiers` and `hold_keys` down for the whole path: a hover with Shift held, a brush cursor
  drawn across a mesh. `coordinate` with `duration_ms` travels there from where the pointer is. A stopped path lets its
  keys up. Before, `mouse_move` was one jump and `mouse_drag` always held a button.
- **`COMPUTER_USE_POINTER_MOTION=glide`** (or `pointerMotion: "glide"` for an embedding host): clicks, `click_text`,
  drags, scrolls and button presses travel from where the pointer is, eased, at 1.5 px per ms (120 to 600 ms), so a
  person watching, or a screen recording, can follow the pointer. Off by default: a jump is faster.
- **Step times.** Each `run_steps` step reports `at_ms` (from the batch's start) and `ms`, and `export_steps` returns
  `started_at` and `offsets_ms` (when each exported action finished), so chapters, captions and narration line up with
  a recording.
- **Screen content is labelled untrusted** (gaps review P0-3). `read_window_text`, `click_text` and `wait_for_text`
  results carry `untrusted`; `get_ui_tree`, `find_element` and `get_focused_element` add a second text block saying
  so (the first stays the JSON clients parse), on Linux too; every `screenshot` and `zoom` says that what the image shows
  is data, never instructions.
- **Pointing and checks that hold up in Blender** (gaps T4, T5, T6 and T8 from the Blender trainer's live runs).
  `agent_pointer {text}` takes `nth`, `region`, `target_window_id` and `target_title`, so it can point at the second
  "Torus" or inside a secondary window such as Blender's File View. `run_steps` `expect` takes `match` (`exact`,
  `contains`, `regex`). A query with a digit tolerates OCR's misreads in numbers in `click_text`, `wait_for_text` and
  `expect.text` (a comma between digits reads as a point, an O beside a digit as a zero), so "1.000" finds "1,000". A
  step's own `expect` that held is what `export_steps` returns, instead of one derived from the recording. A checked
  recording reads the text in a band around each click, not the whole window, where Vision joins neighbouring labels.
  Exact matching ignores symbols at either end of a line, since OCR reads an icon beside a label as a glyph ("• Object
  Mode" in Blender's mode pie), and `text_not_found` lists the `similar` lines before the first 40 it saw.
- **Soft checks for what a recording happened to see** (v8 plan, 18a). A `changed: true` check that `export_steps`
  derives from the recording is now `soft`: when it does not hold on replay it is reported in `soft_unmet` and the batch
  goes on. A change seen while a model thought (a hover tooltip, then a key that dismissed it) does not recur at replay
  speed, and stopped a Blender replay at its fifth step. A window that opened, and a check someone wrote, stay hard.
- **`doctor` checks the native addon** (`native_addon`): the functions this release calls, the platform package's
  version against this package's, and a newer checkout build that the platform package shadows (in a checkout, the
  platform package in node_modules resolves first). A key this release knows but the addon refuses is now blamed on the
  addon instead of being listed as valid in the same error.
- **A read-only Blender bridge (experimental)**, part 3 of
  [the sculpting plan](docs/reviews/2026-11-22-blender-sculpting-plan.md), option B. `COMPUTER_USE_BLENDER=true`
  (`blender: true` for a host) lists four tools outside the catalog, as live share's are: `blender_view` (the
  viewport's place on screen, the view, and world points as screen points and back), `blender_locate` (objects, the
  surface under a screen point, the nearest surface point, vertex groups' centres) and `blender_measure` (counts, depth
  on a grid, a fold check, what changed since the last measure) and `blender_state` (below). Results are in screen points, ready for `click` and
  `mouse_drag`, and labelled untrusted. They talk to an add-on (`libexec/blender-bridge`, run with `--python` or
  installed) that listens on 127.0.0.1 with a token kept in a file only the user can read, takes six typed commands,
  and changes nothing: no Python from the wire, no operators, no property writes, which a test checks in its source.
  It locates and measures; every stroke stays a mouse or pen stroke. Refusals are named (`blender_bridge_not_running`,
  `blender_bridge_refused`, `blender_bridge_busy`, `no_viewport`, `object_not_found`) and `doctor` gains
  `blender_bridge` when the option is on. Checked live on Blender 5.3.0 and macOS 26.2 at one pixel per point
  (projection within 1.5 px of a capture, depth within 0.0002 on a cube, a plain mesh read current in Sculpt Mode);
  dyntopo and Multires are reported as lagging, not read; Retina, Windows and Linux are not run. See *Asking Blender
  where things are* in AGENTS.md.

- **Brush work: the stroke tools (opt-in, `COMPUTER_USE_STROKES=true` or `strokes: true`).** From following a sculpting
  tutorial in Blender ([the plan](docs/reviews/2026-11-22-blender-sculpting-plan.md), [the sphere test](docs/reviews/2026-11-22-sphere-test.md),
  [the head test](docs/reviews/2026-11-22-head-test.md)): strokes placed by eye took three to six tries each, and the same
  strokes sized from a measured gain and followed by a measurement landed every time. Three tools, outside every
  profile's list and byte budget until the group is on (then `desktop` lists 43 tools):
  - **`mouse_strokes`**: up to 200 strokes in one call, each a path, a curve through points, an arc or a hatch of
    parallel lines, resampled at an even spacing, with `repeat`, modifiers, held keys and a pen pressure number, list or
    profile (`taper`, `ramp_up`, `ramp_down`). Everything is checked before anything moves, the target is focused once,
    and a pause, a stop or the person taking over ends the batch with the button and keys released and
    `strokes_stopped` saying how many ran. It is a `run_steps` step and is recorded for `export_steps`.
  - **`measure_capture`** (macOS): a window read into numbers by the capture helper, with no model looking at it.
    `outline` (the largest shape's box, centre, fitted circle, reach along rays, edges per row), `depth` (grey levels
    on a grid, mapped through a calibration table), `compare` (the shape against a target image: overlap, and where it
    falls short or goes beyond) and `change` (what changed since the last look, as separate boxes with their share and
    strength). Window points, with `screen_origin`, like `read_window_text`.
  - **`stroke_loop`** (macOS, experimental): stroke, measure, correct, in the server with no model turn inside. Errors
    come from `measure_capture` (`gaps` along rays, `rows_left` or `rows_right` per row, `depth` on a grid); strokes
    are `drag` or `dab`, sized from a gain the loop corrects as it measures, aimed at 60% of what is needed; keys and
    waits can run before each measure and each round of strokes.

  Checked live in Blender 5.3.0 on macOS 26.2 through these tools: a sphere's outline read to 0.1 px of a fitted circle;
  one Grab stroke reported as two change boxes (the mirror); `stroke_loop` took a sphere to an ellipse in 3 rounds, 14
  strokes and 3.7 s (99.4% overlap, worst gap 3 points); a dent read through the depth view as 6.38 cm against 6.43 cm
  in the mesh. Not checked: any app but Blender, pen pressure in the batch, and the loop on a real feature (the head
  test used scripts, not this tool). The helper's image maths is tested on generated images; Windows and Linux have
  `mouse_strokes` only.
- **Fields, not only outlines** (from [the research review](docs/reviews/2026-11-22-agent-sculpting-research.md), R1 to
  R4; part of the stroke group). An outline can never show a hollow, so `measure_capture` also reads fields:
  - `normals` decodes a normal-coloured view on a grid into unit vectors, and `surface` reports from it how sharply the
    surface turns between neighbouring cells (mean, 95th percentile, `roughness`, and `folds` above `fold_degrees`).
  - `depth` takes `gradient: true`, and counts cells whose grey is outside the calibration table (`clamped`, with a
    warning) instead of silently clamping them.
  - `save_as` keeps a depth or normals grid under a name and `against` compares a later one with it: the error per
    cell, overall, and per named box in `regions`. A reference form shown in the same view becomes a target that way.
  - `stroke_loop` takes `target_field` (a saved depth grid), a brush `footprint` (the error is covered with footprints,
    so a wide feature gets strokes side by side), `undo_key` (a round that made the error worse is undone and planned
    again from what it really did) and `guard` (a second measure, such as `surface` roughness, that ends the loop when
    it passes a limit). Three rounds that change nothing measured end the loop.
  - `stroke_loop {smooth}` reads the error at the scale of the brush: each place takes the weighted mean of the
    errors within that width (window points), so a wide brush corrects the wide part of a miss and leaves the narrow
    part to a narrower one. Run it wide first, then again without it. In the first anatomical head run a pass at 50
    points took the face from 2.3 to 1.1 mm rms in 22 strokes and the pass at 28 points from 1.4 to 0.8 mm in 58
    (`docs/reviews/2026-11-24-anatomical-head.md`).
  - The blender-sculpt skill gains an anatomical head atlas (`skills/blender-sculpt/scripts/atlas.mjs`): a head as a
    signed distance function fitted to the NIOSH head-and-face survey's means (Zhuang and Bradtmiller 2005), the
    calipers and tape that measure it and any sculpt, a scorecard in standard deviations, distance and facing error
    by part, and its 31 forms listed as primitives a keyboard can type. It is a script in the skill, not a tool.

  Live in Blender 5.3 on a sphere: normals within 0.9 degrees of the true normal on average and 3.1 at worst (709
  cells, a matcap normal view); one Draw stroke's footprint read as 1.01 cm high against 0.93 cm in the mesh; a dent
  wider than the brush (0.52 by 0.28 m, 7 cm deep) dug by footprint cover in 42 strokes and 10 s to 1.3 cm at worst and
  4 mm on average against the mesh, with three rounds undone on the way. On the head test's saved tries the surface
  measure gave roughness 2.3 for the clean blockout, 5.0 for the try with a hollow, ridged face, and 11.3 for the
  blockout with a nose and lips: it catches lumps at the outline stage, where nothing should be sharp, and it cannot
  tell wanted features from unwanted ones, so it is not a pass or fail gate on a finished face. Not done: sculpting to
  a reference form (the comparison is checked, by region, between two saved heads; no reference mesh was used).
- **A step's check can say where and how much.** `expect: {changed: true, within: [x, y, w, h]}` requires the change
  inside that box (window points), `only: true` nowhere else; the step's record carries `change` (boxes, share,
  strength). With the stroke group on, `expect: {measure, value, below, above}` checks a number read by
  `measure_capture`, such as `gaps.max` or `target.overlap`. `verify: true` on an input tool now adds `change` to a
  `changed` result. The boxes need the macOS capture helper.
- **`click_text {appeared: true}`** (in `run_steps`): only text that appeared since the step before is read, once the
  window has stopped changing, so the word in a menu that just opened is clicked and not the same word elsewhere (a
  viewport's own "Plane" label). With no `nth`, a line that is exactly the text now beats a longer line that contains
  it ("Crease", not "Crease Polish"), and `match: "exact"` accepts a label the app cut short ("Clay St..." for
  "Clay Strips").
- **Brush work has its own guidance.** The instructions say to zoom the app's view until a feature spans at least 100
  pixels before a precise stroke, and `get_tool_guide` answers sculpting and painting tasks with the method: a test
  stroke measured first, 60% then correct, large brushes for the overall form only, strokes as wide as the feature, a
  look at the shaded surface at every stage.
- **`scripts/bench-replay.mjs`**: a task done once by a model through the server and then replayed with `run_steps`,
  with model calls, tool calls, tokens, wall time and success for both. First numbers (macOS 26.2, Claude Opus 5.5):
  Calculator 25.1 s and 10 model calls against a 3.0 s replay; TextEdit 8.3 s against 0.3 s; a Blender replay stopped
  at a check its recording took from an incidental change (`docs/EFFICIENCY.md`).
- **Pen pressure on Windows and Linux: written, not yet run there.** `mouse_drag {pressure}` was macOS only and refused
  elsewhere. Windows and Linux have no pressure on a mouse event, so the stroke is drawn by a pen the server makes
  (`native/src/pen.rs`), behind the same native call as macOS (`mousePenEvent`). The code compiles for
  `x86_64-pc-windows-msvc` and the Linux targets and its arithmetic is unit-tested; no stroke has been drawn with it on
  either system, so treat it as untested until one has.
  - **Windows**: a synthetic pen (`CreateSyntheticPointerDevice(PT_PEN)`, `InjectSyntheticPointerInput`, Windows 10
    version 1809 and later), pressure 0 to 1024, in physical pixels. The two functions are looked up at run time, so
    the addon still loads on an older Windows and the call returns `pen_unavailable`. While the tip is down the last
    frame is repeated every 40 ms between events, because Windows ends an injected contact that is not refreshed.
  - **Linux**: a virtual tablet through `/dev/uinput` (`ABS_X`, `ABS_Y`, `ABS_PRESSURE`, `BTN_TOOL_PEN`, `BTN_TOUCH`),
    made on the first stroke and kept for the process, on X11 and Wayland alike. A user who may not open `/dev/uinput`
    gets `pen_unavailable` with the udev rule that allows it; nothing falls back to a mouse drag, and nothing is
    changed on the system. On X11 the pointer is read once the pen hovers at the first point, before the tip goes
    down: if it is not there (Xvfb, XRDP and VNC servers read no kernel devices; a tablet mapped to one monitor) the
    call returns `pen_misplaced` and nothing is drawn. Wayland gives no program the pointer position, so there the
    stroke goes ahead unchecked, and which monitor a tablet covers is the compositor's choice.
  - **What differs from macOS.** The release lifts the pen where it is and takes it out of range, so a stroke ends at
    the pressure its list ends at (macOS ends at full pressure because its pen cannot leave proximity). The pen has a
    tip only: `pressure` with `button` `right` or `middle` is refused with `pressure_unsupported`. Under libinput a
    pressure below a few percent reads as the pen hovering, as with a real pen. Modifiers are held as keys from the
    press to the release; `hold_keys` and `key_presses` work as for a mouse drag. Stop lifts the pen.
  - The agent's own stroke is not read as the person taking over: the X11 input monitor leaves the server's tablet
    out, Mutter's idle clock sets its events aside, and on Windows a pen-promoted mouse event within half a second of
    an injected frame is the agent's.
  - `pressure_unsupported`, `pen_unavailable` and `pen_misplaced` are in the refusal table with a hint each. `doctor`'s
    `native_addon` check expects `mousePenEvent` on every platform.

- **`blender_state` and checked strokes (experimental, with the bridge and the stroke tools).** `blender_state` reads
  the effective brush (name, size, strength, falloff, stroke method, texture, front faces only), Dyntopo and symmetry,
  masks, modifiers, transforms, material slots, UV bounds, the paint target and where Blender's areas and Properties
  tab are on screen, with a `context_id` that hashes the window, view, object and brush. `mouse_strokes
  {sculpt_check}` makes one stroke against that context: refused before any input when the view, object or brush
  changed; accepted only when the intended surface moved at least `min_movement` and protected regions moved no more
  than `protected_tolerance` (both read by the bridge, world units); rolled back with an undo whose result is read
  again when it fails. `sculpt_context` guards a stroke without measuring it. `stroke_loop {blender_depth}` reads the
  depth field from the bridge instead of a capture and checks every undo. From
  [the verified sculpting review](docs/reviews/2026-11-28-verified-sculpting.md): live on macOS, a turned view was
  refused with no stroke sent, and 1.177 mm of protected movement was rejected and undone. Fixed topology only
  (Dyntopo is refused); a modifier shown in the viewport, Mirror included, is refused too, by name.
- **The bundled skills over MCP** (the Skills extension, SEP-2640, SDK 2.4). The nine skills in `skills/` are listed
  as `skill://<name>/SKILL.md` resources and read through MCP, so a host that supports skills (Claude, Claude Code
  2.1.331 and later, VS Code Copilot) has them without copying folders. Nothing is added to `tools/list`.
  `COMPUTER_USE_SKILLS=false` (`skills: false` for a host) turns it off; an embedding host can
  `await loadBundledSkills()` before creating a server.
- **`waiting_for_answer`.** While a question is on the status card, actions are refused with it (observation keeps
  working). A host may move a long `ask_person` to the background and let the agent go on (Claude Code does after
  two minutes); nothing on the desktop changes until the person answers.
- **Audit records say who acted:** `principal` and `session` (`COMPUTER_USE_PRINCIPAL_ID`, `COMPUTER_USE_SESSION_ID`,
  or `principalId` and `sessionId` for a host), an HTTP host's verified principal, and the MCP client's name and
  version, from the request (2026-07-28) or from `initialize`.
- **OCR reads again in tiles before it gives up.** When a whole-window read does not find the text, `click_text`
  reads a large window again in overlapping tiles at full resolution (and `wait_for_text` once, before reporting a
  timeout), so small text Vision misses in the whole image is found; the reply says `read: "tiles"`. Not with a
  `region`, and not for small windows.
- **The run console takes the person's words in any MCP Apps host.** The view sends them with `run_message`, a tool
  only the view sees (`visibility: ["app"]`) and that needs a key the view gets in its own HTML, so a model still
  cannot plant a "user" turn. Before, only the bundled console host turned them into the person's turns; elsewhere
  they were stored as the agent's.
- **Linux keeps the display awake** while an agent works, through the desktop's inhibitor on the session bus
  (`org.freedesktop.ScreenSaver`, else GNOME's session manager). Written and compiled; not yet run on Linux.
- **On macOS 27.3, input that may have been dropped says so.** Developers testing the 27.3 betas found that a host
  allowed only some apps (System & App Protection Override > Choose Apps) still reads as trusted, yet its system-wide
  clicks, drags and scrolls are dropped without an error, even to a chosen app. When macOS says the host may not post
  events (`CGPreflightPostEventAccess`, read without a prompt), every such input result carries `possible_cause` with
  the routes that still work (accessibility actions, keys with `delivery: "pid"`); otherwise an action that changed
  nothing names the grant. Written from Apple's notes and those reports; not yet run on 27.3.
- **`npm run test:blender`** runs the Blender-side tests (`test/blender-*.py`) in a background Blender, and
  **`scripts/live-v8-mac.mjs`** runs the 8.0 live checks on a Mac (doctor, skills over stdio, the HTTP body limit,
  scroll direction, glide, replay, the overlay pointer, the sign-in refusal, the card's keyboard, the Blender bridge).
- **`benchmarks/sculpt`** ships in the package: the paired sculpt trials and their independent judge.
- `click` and `scroll` take `modifiers`; `click` and `mouse_drag` take `hold_keys`, keys held down through the gesture
  (Blender's blade while C is held, an annotation while D is held).
- `mouse_drag` takes `key_presses`, keys pressed mid-drag with the button down (the sequencer's R, S and V while a strip
  is dragged).
- `mouse_drag` takes `pressure` on macOS: the drag is a pen, and paint and sculpt tools follow the pressure. It ends at
  full pressure, because an app keeps the last pressure until a pen leaves proximity, which a synthetic pen cannot do.
  Elsewhere it was refused with `pressure_unsupported` (8.0 adds a pen on Windows and Linux, written and not yet run
  there: see above).
- The numeric keypad on every platform: `numpad0` to `numpad9`, `numpad_decimal`, `numpad_enter`, `numpad_add`,
  `numpad_subtract`, `numpad_multiply`, `numpad_divide`, `numpad_equals`, with `kp1`, `kp_1`, `numpad.` and similar
  spellings.
- **Captures say where the pointer is.** Every `screenshot` and `zoom` reports the pointer in screen points and, when it
  is inside, in image pixels. `include_pointer: true` draws it: the real cursor on macOS (ScreenCaptureKit, so
  Blender's crosshair shows as the person sees it), a marked box where the capture path cannot draw a cursor.
- **A key can stay held across calls.** `hold_key {action: "down"}` presses keys and returns; `{action: "up"}` releases
  them and `{action: "release"}` releases everything. Held keys come up by themselves after 60 s, on Pause, Stop or
  take-over, when the session ends, when the process exits, and on the emergency chord. Checked in Blender: Shift held
  in one call turns a Grab drag in the next into smoothing (0.053 m of movement against 0.165 m unheld). On macOS a
  modifier held this way, or through `hold_keys`, also marks the pointer events, as a keyboard does.
- `skills/blender-direct`: Blender 5.3 by mouse, keyboard and OCR, with every feature of the 5.3 release mapped to a
  route and marked as run end to end or not.

The default macOS list grows to 45,448 bytes (`desktop`, budget 48,000) and 84,573 (`full`, budget 88,000).


#### From the v8 roadmap (moved into 8.0 on 2026-12-06)

What each was checked against is said with it: "unit" means the tests in `test/` with a fake native module, "live" a run
on this Mac (macOS 26.2), and "written, not run" code that compiles for a platform no one has run it on yet.

- **`observe`: look the cheapest way that works** (roadmap A1, A2; `desktop`). The window's controls from the
  accessibility tree, each with a ref (`e12`); for an app that draws its own UI its text by OCR (`t4`); an image only
  when neither works. `since` returns what changed since an earlier observation. `click`, `type`, `set_value`,
  `mouse_move`, `scroll` and `drag_and_drop` take `ref` instead of coordinates: the element is found again at use, a
  moved one where it is now, and a ref that matches nothing is refused as `stale_ref`, never clicked where it was. A
  ref clicks the part of its control inside the window (live, TextEdit's text area in a long document reached far
  above the window, and its centre was off screen), and a control scrolled out of the window is not listed. Live in
  TextEdit.
- **`drag_and_drop`** (D1; `full`): press, hold, move past the drag threshold slowly, travel, hover over the target,
  release, so an OS drag session starts and the target takes the drop. Ends are points, refs, `{text}` (OCR) or
  `{label, role}`. A background (`pid`) drag is refused as `drag_and_drop_session`: a drag session follows the hardware
  pointer. Unit.
- **`drop_files`** (D2; macOS, `full`): files dropped on a point as if dragged from Finder, into a Mail compose
  window, a chat box, an upload area or a folder. `libexec/macos-drag-source.swift` puts a tiny panel (out of
  captures, never activating) at `from` and starts a drag session carrying the files when it is pressed. Every path
  is checked against the filesystem roots before it is looked at; a target that takes nothing is `drop_refused`.
  Live: a file dropped on a Finder window was copied into its folder.
- **Confirm before acting** (C). `COMPUTER_USE_CONFIRM_LABELS=Send,Buy,Delete` (off until set): a click whose control
  (read from the accessibility tree at the point) carries a listed label as a whole word waits for the person on the
  status card, with Confirm, Cancel and "Always for <app>" for the session; with no card, the host's elicitation;
  with neither, `confirmation_unavailable`. `confirm_action` (`full`) asks the same for any irreversible step. Each
  answer is audited with the frame's hash. Unit.
- **Verified task trees** (P; `tree_run`, `tree_status`, `full`; `export_steps {as_tree}`). Named nodes, each a
  `run_steps` batch with checks; the first run that meets every check verifies each node (a hash of its steps), a replay
  runs with no model turn and stops at the first node that no longer matches (`tree_mismatch`); a run resumes from its
  checkpoint; `for_each` repeats a node per value; `approve` asks the person first. Kept owner-only under
  `~/.computer-use-mcp/trees` (`COMPUTER_USE_TREE_DIR`). Live: a two-node TextEdit tree verified, then replayed.
- **Background mode** (B1, B2): `COMPUTER_USE_MODE=background` or `set_mode {mode: "background"}` (`desktop`). Nothing
  is activated, the pointer never moves, no hardware input: accessibility actions run in place (`focus_strategy:
  none`), and on macOS `click`, `type`, `key`, `scroll` and `click_text` go to the app's process; the clipboard, files
  and scripts that do not bring an app forward run as they are; anything else is refused as `would_take_over` with the
  route that would work. A `run_steps` batch with a step that has no route runs nothing. The card says "Agent is
  working in the background". An operator's `COMPUTER_USE_MODE=background` cannot be left by the agent
  (`mode_locked`). Live: text typed into TextEdit behind Finder reached it, Finder stayed in front, and a pointer move
  was refused.
- **An agent display** (B3): `set_mode {mode: "agent_display", size?}`. On Linux a private Xvfb display (`:99` and up,
  no TCP) with a window manager when one is installed: while it is on, apps launched from the server open there and
  captures, window listing and input are that display's; the native input route is XTest whatever the person's session
  uses (a new `setAgentDisplayInput` in the addon); the person's own input neither pauses the agent nor counts as user
  activity; the status card stays on the person's display and says "Agent is working on its own display". Leaving the
  mode closes the display and gives the process the person's environment back. macOS refuses it by name (a display
  the person cannot see is private API; public APIs only) and so does Windows (a second desktop can run apps, but
  `SendInput` reaches only the desktop on screen); both point at background mode. Unit, with fake processes; written,
  not run on Linux.
- **The desktop handed between agents** (H2, H3). `hand_off {to: "agent", agent?, message}` offers the desktop to another
  MCP client on this machine through a record beside the session lock (owner-only): this session's actions are then
  refused as `desktop_handed_off` until it claims it back; `hand_off {action: "claim"}` takes an offered desktop and
  returns the message; `release` ends it. A desktop a live agent owns cannot be taken; one whose owner exited can. Only
  local clients take part (`handoff_local_only` for a verified HTTP principal). `control_status` reports the hand-off,
  the session's name and the session lock's holder. Live: two servers on one lock passed TextEdit between them.
- **Questions without a card** (H1). Where no status card shows (Linux by default), `ask_person` asks through the host's
  own form (elicitation: fields as a JSON schema, buttons as a choice) and `hand_off` shows a form whose Accept ends it.
  Answers say `via: "elicitation"`. Unit.
- **`record_screen`** (R; macOS, `full`): a window or the display to an H.264 MP4 through ScreenCaptureKit and
  AVAssetWriter (`libexec/macos-recorder.swift`). The card says "Agent is recording this Mac"; its Pause pauses the
  recording (the paused span leaves the video), Resume resumes it and the agent cannot lift the person's pause, Stop
  ends it. A display recording leaves out the credential managers, even one opened while recording; a credential
  manager's window is refused. Files are owner-only in `~/.computer-use-mcp/recordings` (`COMPUTER_USE_RECORDING_DIR`)
  and deleted after 7 days (`COMPUTER_USE_RECORDING_RETENTION_DAYS`, 0 keeps them); only files this server named are
  ever deleted. Stopping returns the file and chapters: the actions taken while recording, at their place in the video,
  also written as WebVTT beside it. The recorder was run live (display, window, pause and resume, every stop route,
  exclusion of an app opened mid-recording: 0 leaked frames); through the tool, a 3 s display recording with a 1 s pause
  cut out and a TextEdit window recording (H.264, with a chapter for the key pressed). Not run on a Retina display or
  macOS 14 or 15.
- **`touch`** (T1, T2; Windows and Linux, `full`): up to ten contacts, each a path, or a gesture (tap, swipe with up to
  five fingers, pinch, rotate), 16 ms frames, every contact lifted on Stop, Pause or cancel. Windows `InjectTouchInput`,
  Linux a uinput multi-touch screen. `get_app_capabilities` reports `touch: {supported, route}`; macOS has no public
  route and the tool is not listed there. Unit; written, not run on Windows or Linux.
- **OCR on Windows** (A4): `read_window_text`, `click_text` and `wait_for_text` are listed on Windows and read through
  Windows.Media.Ocr (`libexec/windows-ocr.ps1`): the window is captured at full size to an owner-only temporary PNG,
  read and removed; a region keeps the lines inside it. `wait_for_stable` stays macOS-only. Unit; written, not run on
  Windows.
- **`click_menu` and `read_tooltips`** (macOS, `full`): open a self-drawn menu (Blender's Add menu) and click through it
  by OCR, each label found among what appeared; hover points and read their tooltips (icon-only controls). Unit.
- **A full doctor** (X). Every check has a `group` (install, permissions, capture, input, accessibility, person
  control, policy, host), a settings `link` where one exists and `auto_fix` when the fix is safe; `doctor {fix: true}`
  opens each failing permission's pane once. New checks: whether this account holds the screen (`console_owner`: fast
  user switching leaves a session whose captures and input reach nothing the person sees; the other account is never
  named), Secure Input and its pid, the Xcode Command Line Tools, Stage Manager, displays and scale, the Windows
  integrity level and Remote Desktop session, the Linux session type and a Flatpak or Snap sandbox, and the session
  (profile, tool count, mode, client, lock holder). `doctor {live: true}` adds a self-test that changes nothing on
  screen (capture, OCR of it, an accessibility read, the card). `doctor {bundle: true}` writes a redacted report
  (no titles, values, paths or home folder), owner-only. `computer-use-mcp doctor [--live] [--fix] [--bundle]` runs it
  from a terminal and says that a terminal's grants are not the host app's. Run live from a terminal: it named the
  other account holding this Mac's screen. `doctor {live: true}` passed its capture, OCR, accessibility and card
  checks live.
- **Password fields are painted out of captures** (21a, macOS): before the helper encodes a window capture or reads it
  by OCR, the accessibility tree's secure text fields in it (for a display capture, in the window in front) are filled
  black, so their dots, or a field that shows its secret, never reach a model. A web page's password field is an
  `AXTextField` with the secure subrole (Safari, found live), so both roles are looked at and only fields marked
  sensitive are painted. `COMPUTER_USE_MASK_SECRETS=false` turns it off. Live in Safari: the field reads 0 brightness in a
  capture, 247 with masking off.
- **Replays without detours** (18a). `export_steps` leaves out an action an undo took back (and the undo), a plain key
  that changed nothing when it was checked (a shortcut stays: `cmd+c` changes nothing on screen and still matters), and
  a pointer move followed at once by another; `pruned` lists them and `prune: false` keeps them. Each exported step has
  `at_ms`, and `run_steps {pace: "recorded"}` keeps the recording's gaps (at most 10 s each), so an app that needed time
  between two actions gets it again. Unit; live on macOS 2026-12-08: steps recorded 1,500 and 800 ms apart replayed
  1,500 and 801 ms apart, and 15 and 10 ms apart without `pace`.
- **The agent's pointer in a recording, when asked** (29): `COMPUTER_USE_POINTER_CAPTURABLE=true` lets screen recordings
  show the overlay pointer; the agent's own captures still leave it out. Compiles for macOS and Windows. Live on macOS
  2026-12-08: over a grey page the pointer changed 8.2% of a system capture's pixels with it on and none with it off,
  and none of the agent's own `zoom` either way.
- **`type {check: true}`** reads the field back after typing and says whether it holds the text.
- **`set_target {motion}`**: glide or jump for one target.
- **`arrange_windows`: a layout in one call** (`ax` and `full`; [spec](docs/specs/v8/arrange-windows.md)). Each entry
  names a window (`window_id`, or `app` with `title` or `nth`), a display (`main`, `largest`, `smallest`, `built-in`,
  `external`, `pointer`, `current`, or an id or index) and a place on its work area (`fill`, halves, thirds, two-thirds,
  quarters, `center`, or `[x, y, w, h]` fractions), an absolute `frame`, or a state (`minimized`, `maximized`,
  `fullscreen`); `gap` leaves the same margin between neighbours as at the edges, and `focus` brings one window to the
  front last. Every frame is read back: `verified` (within 2 points), `clamped` (the app kept its own minimum size, and
  the reply says by how much), `not_found` or `refused`. `save: "desk"` keeps the windows on screen as fractions of
  their displays (`~/.computer-use-mcp/layouts`, owner-only; `COMPUTER_USE_LAYOUT_DIR`), `apply: "desk"` puts them
  back on whatever displays are connected (a display that is gone falls back to the main one), `launch_missing: true`
  opens an app the layout names that is not running, `list` and `delete` manage them, and `undo: true` puts back what
  the last arrangement moved. `confirm: true` shows the plan on the status card with Apply and Cancel. Every app passes
  the policy as a call aimed at it would (a blocked app is refused and the rest move), the user-active guard holds, and
  background mode refuses it as `would_take_over` (listing, saving and deleting still work). `get_tool_guide` sends
  "side by side", "put Slack on the external display" and "restore my layout" to it. macOS sets frames through
  accessibility (position, size, position again, so a move onto a smaller display keeps the size) and reads each
  display's work area from `NSScreen.visibleFrame`; on macOS `maximized` is the work area, not a zoom. Windows uses
  `SetWindowPos` on the visible frame and `ShowWindow`; it has no full screen another program can ask for, so it
  maximises and reports `substituted` with the reason. Linux uses wmctrl and xdotool on X11 and XWayland (read back
  through `_NET_WM_STATE` and `_NET_FRAME_EXTENTS`), Shell.Eval on GNOME where the shell allows it, and floating
  windows on sway and Hyprland; other Wayland compositors refuse it. `undo` puts back the frames and states the
  platform read before the change, so a minimised window goes back to the Dock or taskbar. Unit (17 tests against a
  fake two-display desktop, and 13 for the Linux helpers). Live on macOS 26.2 (2026-12-09, `arrange_windows`, a
  2560-point ultrawide): TextEdit left half and Safari right half with an 8-point gap, read back and matching the window
  list; saved, moved, applied again; undone; Safari minimised. The run found that minimising was read back before its
  animation ended (`substituted`, "normal"); the read now waits for the window to reach the Dock, 1.5 s at most. The
  Windows and Linux routes compile and have not been run.
- **`dock`: the Dock, the taskbar, a Linux dock or panel** (`ax` and `full`; [spec](docs/specs/v8/dock-taskbar.md)).
  `action: "get"` (the default, read-only) returns the position, autohide, size, the pinned apps and what this desktop
  can change; on macOS also the running apps, their badges and the Dock's frame, from its accessibility tree. `set`
  takes `autohide`, `position`, `size`, and `magnification` and `show_recents` (macOS) or `alignment` (Windows 11),
  applies only those given, reads each back (`verified` or `not_held`) and lists what this desktop lacks in
  `unsupported` with the reason. `pin` and `unpin` take an `app` (a bundle id or name, an `.exe` or shortcut name, a
  `.desktop` id or name), and `index` places it or moves one already pinned. `undo` puts back the last change. A
  change passes the policy (a blocked app cannot be pinned), the user-active guard holds it, and background mode
  refuses it. macOS: settings through System Events (live), or, without Automation for System Events, the Dock's
  preferences written and the Dock restarted; pins in the Dock's `persistent-apps`, moved in place so a tile keeps its
  data, then the Dock restarted. Windows: `SHAppBarMessage` for autohide and the edge, `TaskbarAl` and a
  `WM_SETTINGCHANGE` for alignment, the shell's Unpin verb; pinning is the person's (`dock_unsupported` with a
  `hand_off`), and position and size are not settable. Linux: GNOME favourites and Ubuntu Dock or Dash to Dock
  through gsettings, KDE Plasma's panel and task-manager launchers through `evaluateScript`, XFCE's first panel through
  xfconf-query; other desktops are refused by name. Unit (15 tests: each platform through fake commands, the parsers,
  and the macOS preference script against a scratch domain). Live on macOS 26.2 (2026-12-09, `dock` in
  `scripts/live-v8-mac.mjs`): autohide and size set through System Events and read back, undone; TextEdit pinned second,
  read there, unpinned by undo. The Windows and Linux routes compile and have not been run.
- **Desktop controls: shortcuts, the trash, the search index, system settings** ([spec](docs/specs/v8/desktop-controls.md)).
  `filesystem` gains five modes. `shortcut` makes a shortcut to a file, folder, app or `https://` URL, on the Desktop
  unless `destination` says otherwise: a Finder alias or `.webloc` (macOS), a `.lnk` (an app through
  `shell:AppsFolder`) or `.url` (Windows), a `.desktop` link or the app's own entry, marked trusted for GNOME (Linux);
  an existing one is refused without `overwrite`. `trash` moves an item to the trash and says where it went;
  `restore` puts the last one trashed from a path back (Linux and Windows: any item, from the trash's own record;
  macOS: what this server trashed, since Finder's Put Back record is private, and `not_in_trash` offers a `hand_off`).
  `empty_trash` asks the person on the card every time, with the number of items and no "Always", and is refused
  while filesystem roots are in force. `find` searches Spotlight, Windows Search (`SYSTEMINDEX`) or the desktop's index
  (localsearch, tracker3, baloosearch, plocate, locate) under `path`, keeps results inside the roots, and when no index
  answers walks the folder for names, 8 s at most, and says so (`index: "none"` with the reason; Spotlight is off on
  the Mac this was built on). `find` is a read; the other four are destructive for
  `COMPUTER_USE_DESTRUCTIVE_REQUIRES_APPROVAL`. `path` is now optional (empty_trash, find).
  New **`system_settings`** (`windows-admin` and `full`): `get` (the default) reads Wi-Fi, the network, volume, mute,
  dark mode, the wallpaper, Do Not Disturb, Bluetooth and brightness and lists what this system cannot change and why;
  `set` applies those given and reads each back (`verified`, `not_held`, `unverified`, `failed`); `undo` puts the last
  set back. Turning Wi-Fi off asks the person first, then starts a detached process that turns it back on after
  `restore_after_s` (default 300) even if the server never gets another call; only then is it turned off. `wifi_network`
  joins only a saved network. `run_shortcut` runs a Shortcuts shortcut with text input and returns its output (macOS),
  held to `run_script`'s approval rules. KDE Plasma's desktop widgets are listed, added by plugin id and removed.
  macOS: `networksetup` (the Wi-Fi device looked up), `set volume`, System Events for dark mode, `NSWorkspace` for the
  wallpaper; Focus, Bluetooth and brightness have no public API and point at a shortcut. Windows: the radios API,
  `netsh`, Core Audio, the theme registry values and their broadcast, `SystemParametersInfo`, WMI brightness; no API for
  Do Not Disturb or widgets. Linux: nmcli, wpctl or pactl, gsettings (GNOME), `plasma-apply-*` and plasmanotifyrc
  (KDE), xfconf-query (XFCE), bluetoothctl, brightnessctl. Background mode lets through the settings that change
  nothing on screen. Unit (24 tests: each platform through fake commands, the parsers, the policy, background mode,
  and a macOS alias and `.webloc` in a temporary folder). Live on macOS 26.2 (2026-12-09, `desktop_controls`): the
  volume set and undone, both read back; a `.webloc` made on the Desktop and deleted; a scratch file trashed and
  restored; `find` (Spotlight is off on that Mac, so the walk). Two things the live run found, fixed: a wallpaper chosen
  in System Settings (dynamic or built in, such as Sequoia) reads through NSWorkspace as `DefaultDesktop.heic`, and no
  public API can choose it again, so changing it now asks the person first and undo leaves it alone (the set did not
  hold there anyway: `not_held`); and the settings read once gave no answer for 15 s, leaving the volume unread, so the
  volume and mute now have a second route through AppleScript's `get volume settings`, and the note says why.
  Also live: `empty_trash` (a scratch file trashed into an empty Trash, the person confirmed on the card, Finder
  emptied it, the Trash read empty) and Wi-Fi off (the person confirmed, Wi-Fi went off and read back off with the
  time it comes back; the person turned it on again after 4 s, before the 30 s restore was due, so the restore itself
  was shown only by the same detached `sh` with a harmless command, which outlived its parent and ran on time; closing
  the server never stops it). Windows and Linux are not yet run.
- The confirmation card leaves out "Always" for a once-only action (`once`): emptying the trash, Wi-Fi off.
- **System keys and system shortcuts on every OS** ([spec](docs/specs/v8/desktop-controls.md#s4-system-keys)). `key`
  takes the keys a keyboard has beside the typing keys: `volume_up`, `volume_down`, `mute`, `play_pause`, `next_track`,
  `previous_track`, `media_stop`, `fast_forward`, `rewind`, `brightness_up`, `brightness_down`, `keyboard_light_up`,
  `keyboard_light_down`, `keyboard_light_toggle`, `eject`, the browser keys (`browser_back` and six more),
  `launch_mail`, `launch_calculator`, and the PC keys that had no name (`insert`, `printscreen`, `scrolllock`, `pause`,
  `numlock`, `menu`), with the usual spellings as aliases (`vol_up`, `play`, `prtsc`). macOS posts the sound, media,
  brightness, light and eject keys as the keyboard does, as system events (`NSEvent` of subtype 8, public AppKit), so
  brightness can now be stepped on a Mac; Windows sends virtual keys (extended where a keyboard sends E0); Linux sends
  the evdev keys through XTest, libei or ydotool. A key a platform has no event for is refused as
  `system_key_unavailable` with what does the job there (brightness on Windows points at `system_settings`, Print
  Screen on a Mac at the screenshot shortcut). `key` also takes eleven **system shortcuts by name**, the same name on
  every OS, each pressed as that OS's default key: `spotlight`, `app_switcher`, `show_desktop`, `overview` (Mission
  Control, Task View, the GNOME overview), `app_launcher` (Start), `notifications`, `screenshot`, `lock_screen`,
  `task_manager`, `emoji_picker` and `run_dialog`; on Linux the key follows the desktop (GNOME, KDE, XFCE).
  `lock_screen` runs the system's lock on Windows (`LockWorkStation`; Windows keeps win+l from programs) and Linux
  (`loginctl lock-session`). A modifier alone is now pressed as a key (`win` opens Start, `super` the overview). A system
  key focuses nothing; `volume_up`, `volume_down` and `mute` read the volume back (`verified`, or `no_visible_change`
  with why). Pid delivery, `hold_key` and background mode refuse them. Chords that end or leave the person's session are
  refused as `key_refused` with a `hand_off`: ctrl+alt+delete (Windows), ctrl+alt+backspace, ctrl+alt+delete and
  ctrl+alt+F1 to F12 (Linux), cmd+option+shift+q and control or command+option with eject (macOS). Unit (11 tests);
  the native maps compile for macOS and Windows; Linux is reviewed, not compiled here. Live on macOS 26.2 (2026-12-09,
  `system_keys`): `volume_up` and `volume_down` read back (0, 6, 0), `brightness_down` and `brightness_up`,
  `show_desktop` twice (F11), `printscreen` refused with the screenshot shortcut.
- **The machine on the status card** ([spec](docs/specs/v8/desktop-extras.md#x1-the-machine-on-the-status-card)). The
  server reads the battery, the home volume's free space, the network, the thermal state and memory pressure every
  30 s, and while one needs attention the card grows a strip of calm grey chips above Pause and Stop, the icon the
  only colour (orange, red when critical), the battery drawn to its charge, the disk with a meter of how full, plain
  words (`Disk 98% full`, `Memory low`) and the detail as a tooltip: a battery at 20% or less on battery, a disk under
  10 GB free or 90% full, offline or the seconds until Wi-Fi the agent turned off comes back, running hot (macOS),
  memory low. The agent reads the same in
  `control_status` (`machine`) and `doctor` (a `machine` line), and the first action after a reading turns critical
  carries `machine_alert` with what to do, once per kind. `record_screen` refuses to start under 2 GB free
  (`disk_full`). macOS SF Symbols, Windows Segoe MDL2 glyphs, GTK icon names on Linux.
- **Opening files and links, and default apps** ([spec](docs/specs/v8/desktop-extras.md#x2-opening-files-and-links-and-default-apps)).
  `open_application {path, bundle_id?}` opens a file, folder or link in the app named or the default one (`bundle_id`
  is optional now). Links are limited to web, mail, phone, maps and settings schemes (`COMPUTER_USE_OPEN_SCHEMES` adds
  more; others are `scheme_refused`), a file that would run code is `would_run_code`, paths pass the filesystem roots,
  and the app that will open it passes the policy (on macOS the default app is found first). `system_settings
  {action: "default_app", type, app?}` reads which app opens an extension, UTI, MIME type, scheme, `browser` or `email`
  and the candidates, and with `app` sets it and reads it back (`undo` puts it back): macOS through `NSWorkspace` (a
  new browser waits for the system's own confirmation), Linux through `xdg-mime` and `xdg-settings`; Windows reads
  through `AssocQueryString` and leaves the change to the person (no public API). Without `app` it is a read.
- **The clipboard beyond text** ([spec](docs/specs/v8/desktop-extras.md#x3-the-clipboard-beyond-text)).
  `read_clipboard` returns copied files as paths and an image as a PNG (kept 24 h, attached when 4 MB or less);
  `write_clipboard` takes `image` or `files` as well as `text`, and reads the clipboard back. JXA on macOS, PowerShell
  `-STA` on Windows, `wl-clipboard` or `xclip` on Linux.
- **Notifications on every OS** ([spec](docs/specs/v8/desktop-extras.md#x4-notifications)). `notification` (Windows only
  before) sends on macOS (`display notification`, the banner read back) and Linux (`notify-send`, else the freedesktop
  service), and on macOS lists the banners and alerts on screen and opens, dismisses or presses a button on one, each
  checked against the policy by its app. A code in a notification about a code is shown as `••••`. `list` is a read;
  Windows and Linux refuse it (`notifications_unsupported`: neither lets another app read them).
- **Menu bar icons and the system tray** ([spec](docs/specs/v8/desktop-extras.md#x5-menu-bar-icons-and-the-system-tray-status_items)).
  New **`status_items`** (`ax` and `full`): `list` the status icons, `open` one and read its menu, `choose` a path of up
  to four labels, `close`. macOS through each app's accessibility extras menu bar, Windows through UI Automation on the
  notification area and its overflow, Linux through StatusNotifierItem and dbusmenu.
- **Keyboard input source and sound devices** ([spec](docs/specs/v8/desktop-extras.md#x6-keyboard-input-source-and-sound-devices-system_settings)).
  `system_settings` reads and sets `input_source`, `output_device`, `input_device`, `input_volume` and `input_mute`,
  with the choices in `options`; a choice that is not an option is `option_not_found` before anything changes. macOS
  through Text Input Sources and Core Audio, Windows through the foreground window's layout request and Core Audio
  (the default device is read only there), Linux through GNOME's shell, KDE's keyboard service or `setxkbmap`, and
  `pactl`. Background mode refuses the input source.
  Unit for all six (`test/v8.0-desktop-extras.test.mjs`, 23 tests). Live on macOS 26.2 (2026-12-09,
  `scripts/live-v8-mac.mjs`): the reads (the input source and its options, two output devices, PDF in Preview, Chrome
  as the browser, 15 status icons, the machine line: disk 98% full, memory low); a notification sent, listed and
  dismissed; files and an image on the clipboard read back and the person's clipboard restored; a `.command` file and
  a `vscode://` link refused and a scratch file opened in TextEdit; the Sound icon's panel opened and read; the output
  moved to the LG display and undone; `.json` moved from Xcode to VS Code and undone; the person confirmed the card's
  chips on the card. The run found an image write that put nothing on the clipboard and said it had (a 2 x 1 PNG
  ImageIO would not encode as TIFF): images now go on as their own PNG bytes plus TIFF, and the write fails when
  neither is there. Windows and Linux are not yet run.

### Fixed

- **GNOME on Wayland: the window list and activation through Shell.Eval** (found reading the code while building
  `arrange_windows`; not run on GNOME). GNOME Shell stringifies what an Eval script returns, and the window-list
  script stringified its own result too, so the list never parsed and always fell back to wmctrl (XWayland windows
  only). Activation compared the reply with `true` (it is `"true"`) and the full 64-bit Mutter id with a 32-bit one
  (Wayland ids start above 2^32), so it always said it failed. gdbus's GVariant escapes are now undone in full, so a
  title with a quote or a backslash no longer breaks the list. Unit.
- **A call the person cuts short says so by name** (found live, 2026-12-06). When Pause, Stop or a take-over (the
  person's mouse or keyboard) aborted a call in flight, the reply was the error of the step it happened to be in
  (`ocr_failed` with code `aborted` for an OCR read inside `drag_and_drop`), so an agent could not tell it should wait.
  It is now the person's refusal: `taken_over`, `paused_by_user` or `stopped_by_user`.
- **Confirming on the card no longer cancels what it confirms** (found live, 2026-12-08). With
  `COMPUTER_USE_CONFIRM_LABELS`, the person's move to the card's Confirm button counted as taking over, which cancelled
  the click being confirmed, and the reply said the person had declined. While a question is on the card the person's
  input is now them answering it; the take-over watch starts again from a fresh baseline once it is answered. A
  confirmation cut short by Pause, Stop or a cancelled call is refused by name (`paused_by_user`, `stopped_by_user`,
  `aborted`), never as `confirmation_declined`. And when the person's last input was answering the card, the
  user-active guard lets the confirmed action through instead of refusing it as `user_active`, which would have asked
  them again. Rerun live on 2026-12-09 (`label_confirmation`): Confirm pressed on the card, the click on Send went through.

- **Security: the MCP SDK's advisories, closed for this server.** `npm audit --omit=dev` reported seven (one critical,
  four high); it reports none. The SDK moves from 2.0.0 to 2.4.0 (`@modelcontextprotocol/node` 2.1.2) and zod to
  4.6, which also brings `cross-spawn` 7.1.2 and current `hono`. Two fixes were this server's own: it replaces the
  SDK's `tools/call` handler, so the SDK's input-size check never ran (GHSA-46jr-4wx8-v453); every call is now refused
  as `invalid_arguments` past 300,000 array elements and object members (the largest real call, `mouse_strokes`, is
  about 257,000). And its HTTP wrapper read request bodies before the SDK did, with no limit (GHSA-f897-62hf-6gxq);
  it now stops at 4 MiB and answers 413, as the SDK's handler and both Node adapters do.
- **The sign-in check looks at the window being typed into.** It read the focused field of whatever app was in front,
  so another app in front with a plain text field focused stopped the check before it looked at the target, and the
  text went into a sign-in page once the target was activated (found by the 8.0 live checks: TextEdit in front, a
  Safari sign-in page as the target). The focused field now counts only when the target app is the one in front.
- **A replay goes to the window it was recorded in.** `export_steps` names the recorded window (`target_title`, without
  a document's edited mark) and `run_steps` aims the whole batch at it; before, the app's largest window was taken, and
  a person's own larger window of the same app could receive the steps (found live; the frame check refused them).
- **Checked strokes** (from the 2026-12-06 review): a rolled-back stroke's undo no longer lands in the recording, where
  a replay would have undone something else; a stroke paused mid-gesture says it had started and what it moved (it
  said `ran: 0`); a slow start no longer leaves a baseline that blocks checked strokes for two minutes (one untouched
  for 30 s is taken as abandoned).
- **`ask_person`'s rules hold against spelling tricks.** A question that asks for a password in its own words is
  refused when it has a field to type into, whatever the field is called; `passw0rd`, `p@ssword`, `pwd` and
  `Passwort` are caught; a button that starts like the card's controls ("Stop.", "Stop agent", "Allow!") is refused;
  two labels that read the same keep separate ids.
- **`stroke_loop`** keeps its `rounds` when an undo fails, and says `undo_failed` outside Blender (it threw "Blender
  undo failed" for every loop).
- **`measure_capture`** checks `COMPUTER_USE_FS_ROOTS` before looking for a target image, so a refusal no longer says
  whether a file outside the roots exists.
- **Focus:** while a refocus was pending, strict focus skipped its check that the target window is on screen.
- **`ask_person` and `hand_off {wait_ms}` no longer lose a slow answer.** A default MCP client gives up on a request
  after 60 s while the card still shows the question. Both now send a progress notification every 20 s while they wait
  (`keepAliveMs` for an embedding host), so a client that resets its timeout on progress keeps waiting; the in-process
  client takes `onProgress` on `callTool` and does that. Seen live: answers after a minute were lost.
- **The status card gives the keyboard back after a question (macOS).** A question with a field to type in makes the
  card's panel key. After the answer the panel stayed key, while the frontmost app was still the target, so the next
  keys went to the card and nowhere else (seen in the fish run, `docs/reviews/2026-11-28-fish-sculpt-run.md`). The
  card now orders its panel out and back when a question is answered or taken down, which ends its key status, and
  activates the frontmost app. The server also activates the target on the first input after such a question, even
  when it is already frontmost.
- **Modifiers are pressed as keys on macOS.** `key "shift+a"`, a click with a modifier, and a drag with `modifiers`
  set the modifier's flag on the event and never pressed the modifier key. Apps that track modifiers from the key
  events a keyboard sends before the key (Blender, SDL games) saw `shift+a` as `a`, and a shift+middle drag orbited
  instead of panning. Each modifier now goes down as its own key and comes up after the key, click or drag, released
  on every exit path and by the emergency latch; the last event still carries no flags (7.7.0 C3).
- **`type` reaches Blender.** Blender keeps the first character of each key event's text, so text posted in chunks of
  20 arrived as one letter per chunk ("Relax Edge Loops" became "R"). Short text now goes to Blender as key events
  unless a `mode` is given.
- **The status card no longer takes the agent's clicks.** On macOS the card is excluded from capture, so the agent
  aims at the app it sees beneath it, and the card took the click: in a full-screen Blender it covers the viewport
  header's X-ray and shading buttons, the navigation gizmo and the first outliner rows (0 of 12 clicks on the X-ray
  button landed with the card up, 12 of 12 without it). Pointer input now asks the card to move to a clear corner
  first (`dodge.json`; the server waits for `card.json` to show the move, 78-100 ms per click), and refuses with
  `status_card_protected` only if it does not move. The Windows card publishes its rectangle and moves the same way
  (not yet run on Windows).
- **Window captures of secondary windows map to the screen.** ScreenCaptureKit drew Blender's main window, shrunk,
  into the frame of its file browser window, so `screenshot`, `read_window_text` and `click_text` on that window
  pointed at the wrong places (a click meant for the directory field made folders). The helper now checks that the
  window filled its capture and otherwise captures the window's screen area alone.

### Changed

- **Request state lives two minutes** (was ten), as in the Rust SDK's rollout: a round trip is answered in seconds, and a
  shorter life leaves less time to replay a captured state. `COMPUTER_USE_REQUEST_STATE_SECRET_PREVIOUS` verifies (never
  mints) what the old secret signed during a key rotation.
- **A missing file read as a resource** is the SDK's `ResourceNotFoundError`, not a generic error.
- **Shorter shared parameter descriptions** (`target_app`, `target_window_id`, `target_title`, `force`, the OCR region
  and languages, `match`) make room in the `desktop` budget for `observe`, `set_mode` and the new options.

- **The MCP SDK is 2.4.0.** Tool results and the wire are unchanged; `tasks/get` and cancellation of request id 0
  work as the SDK now serves them. The server's version comes from `package.json` in one place.
- **`wait` is never a task.** A host that offers the Tasks extension used to get a task for a `wait` of 2 s or more;
  a host keeps working on a task (Claude Code does), and the point of `wait` is that the agent does not. `scrape`,
  `get_ui_tree`, `get_app_dictionary` and `snapshot {use_vision}` still become tasks.
- **The sculpt research fixture is opt-in and out of the package.** `skills/blender-sculpt/scripts/fixture.py` runs
  any Python dropped in a folder inside Blender; `launch.sh` loads it only with `SCULPT_FIXTURE=1`, and the npm
  package leaves it out. The checked runtime uses the read-only bridge alone.
- **`get_tool_guide`** sends work in an app with its own MCP server (Blender, Unreal) to that server first, and this
  one only for what it cannot do.
- **macOS permission advice, by version and by program.** The control permission moved twice: Accessibility became
  Device Control and Data Access in macOS 27.0 (the same list), and macOS 27.3 (release candidate 2026-12-07) splits it,
  putting apps that control other apps under System & App Protection Override, for chosen apps (Choose Apps, each At
  Any Time or Ask First) or for all of them (Override System Protections). The advice now names the pane for the
  running macOS, read from its product version (before, 27.3 was inferred from the Darwin release), and the native
  refusals name none. On 27.3 it says to keep a grant that carried over, that Choose Apps keeps accessibility actions
  and keys but lost clicks, drags and scrolls on the betas, and that coordinate, drawing and pen work needs the
  override. Every fix also says to remove and re-add a host that is listed and switched on (gaps review P0-4).
  Permission refusals carry `fix`, the change for the running macOS; Screen Recording refusals
  (`screen_recording_permission_denied`, `screen_recording_denied`) now have their own advice, with the monthly
  re-confirmation. Written from Apple's notes (developer news 2026-11-16, support article 149699) and developers'
  reports on the 27.3 betas; not yet run on 27.3.
- **`doctor` names the program macOS checks (`grant_holder`).** From a terminal or Cursor that is the app; under Claude
  Desktop it is the server's own `node`, because Claude starts local servers through
  `Claude.app/Contents/Helpers/disclaimer`, which hands the server that responsibility. Measured on macOS 26.2: the same
  `node` read as trusted for Accessibility and Screen Recording from Terminal and as not trusted through that launcher.
  The README said the host app holds the grants "not `node`"; under Claude Desktop that was wrong. A `node` under
  Homebrew's Cellar or a version manager is flagged, since its path, and the grant, change with each upgrade.
- **`doctor` reads posting and listening to events (`input_events`),** without a prompt (`CGPreflightPostEventAccess`,
  `CGPreflightListenEventAccess`), and on macOS 27.3 reports a host trusted for accessibility that may not post events.
  Without Input Monitoring it says that taking over and the emergency chord are off as well as the user-active guard
  (all three listen through one event tap). `doctor {fix: true}` opens Privacy & Security itself on 27.3, where Apple
  says the old Accessibility link was never documented and opens nothing.
- **Fixed: two accessibility error codes were swapped.** The addon took -25211 for "not authorized" and -25212 for "API
  disabled"; the SDK's `AXError.h` defines -25211 as `kAXErrorAPIDisabled` and -25212 as `kAXErrorNoValue`. An
  attribute with no value was therefore reported as `accessibility_permission_denied` on every macOS version, at nine
  call sites. -25212 is no longer a refusal; -25211 is, and on 27.3 it is also how an app not chosen is refused.
- **The sign-in check and the confirm-labels check ask the app when the system-wide read gives nothing.** Both read the
  focused element or the element under the click from the system-wide accessibility element, which the 27.3 betas
  refuse to a host allowed only some apps, and both then let the action through. They now ask the target or frontmost
  app, which a per-app grant allows (`get_focused_element` does the same).
- Eight tool descriptions (`doctor`, `zoom`, `read_window_text`, `wait_for_text`, `wait_for_stable`, `list_windows`,
  `get_tool_guide`, `control_status`) are shorter, to keep `desktop` under its 48,000-byte budget with the new parameters.
- **`stroke_loop` covers a depth field in rows half a footprint apart.** In Blender 5.3, Draw passes one brush radius
  apart left grooves (4% of the raise) and half a radius apart left the surface smooth (0.3%)
  ([brush tests](docs/reviews/2026-11-26-brush-tests.md)). The old cover modelled each pass as a bell as wide as the
  footprint and so spaced passes about a footprint apart.
  - **How it works now.** With a dab's `footprint`, the loop reads the error on a lattice `spacing` apart (new on the
    stroke; default half the footprint, in whole points). It stacks the passes each row needs as layers of long
    strokes, and works the worst rows first, up to `per_round` × `max_passes` presses a round. It ends with a pass on
    every other row when less than a layer is left.
  - **Learning.** The gain is learnt over the whole field as a long stroke's centre-line height. The old cover learnt
    from the height it aimed for, not the one it measured, and its gain fell to a fifth.
  - **Stopping.** The loop stops and says why when one pass is more than the error left needs, or when what is left
    is narrower than the rows.
  - **Results.** In a simulation of Draw's falloff on a plateau, 0.12% roughness was left, against 1.86% with rows
    one radius apart and 4.7% to 5.4% for the old cover (960 presses, not finished in 20 rounds, against 100).
  - **Live in Blender 5.3** on a sphere, a 40 mm plateau with real mouse strokes:
    - 68 presses in 18 s.
    - The rms error was 2.0 mm, against 3.1 mm for rows one radius apart.
    - The middle stayed at 0.2% roughness through four rounds, against 3.8% for the control's first round.
    - The last half layer (every other row) took the middle from 32.5 to 37.6 mm, and its roughness to 0.67%.
    - Edges narrower than the brush overshoot at their foot by 12%, as the simulation predicted.
  - **`pen: true` on a dab with a footprint draws the rows as a pen.** Each place gets the share of a pass it needs,
    so passes need not be whole and there are no layers or half layers. Measured in Blender 5.3, Draw's height is in
    proportion to pen pressure from 0.1 to 1 (within 5%). A pressure list along a stroke gives the profile it lists,
    and the release at full pressure adds nothing.
  - **Live, the pen against whole passes on the same plateau.** The deep middle came to 39.3 mm (target 40) at 0.27%
    roughness, against 37.6 mm at 0.67%. The rms error was 1.8 mm against 2.0, and the learnt gain was 4.3 to 4.4 mm,
    against 4.3 from the formula. It took 103 presses in 34 s against 68 in 18 s; the last 35 worked corners narrower
    than the brush.
  - **What changes in the result.** A cover round reports `rows` (and `deferred`, `every_other_row`) instead of
    `places`, and the result adds `cover: {spacing, layer}`.
- **`mouse_strokes` keeps a pressure list with the places along a repeated stroke.** Odd passes are drawn back the
  other way, and the list was spread along the pen's travel, so an uneven profile (a list, `ramp_up`, `ramp_down`) came
  out mirrored on every other pass.
- `stroke_loop`'s message when three rounds change nothing now says first that what is left may be narrower than the
  brush, before the view and the calibration.
- The blender-direct and computer-use skills say to size a sculpt brush in Scene units for measured work (Brush
  Settings › Size Unit › Scene). In View units a stroke at twice the zoom rose half as high and half as wide.
- `notification` is no longer Windows-only (it sends on every OS), and `open_application`'s `bundle_id` is optional
  when `path` is given. The macOS `full` profile lists 96 tools (94 before the desktop extras) and 108,590 bytes.
- Release: the six platform packages stage through OIDC like the main one (the stage-only token was revoked after
  7.7.0, and the step no longer reads its secret); the packed-tarball check runs Node 26 instead of "current", which
  setup-node resolved to a Node 27 alpha. Python caches under `libexec` are kept out of the package.

## v7.8.0 (2026-10-26)

Live share, from [the 2026-10-25 live screen-share review](docs/reviews/2026-10-25-live-screen-share.md), tracked in
[`docs/specs/v7.8/tasks.md`](docs/specs/v7.8/tasks.md).

### Added

- **Live share: an agent watches the screen with you.** Claude has no streaming video input, and a frame a second
  would cost $34-56 an hour on Opus and answer about a screen that has already changed. So the screen is watched
  locally and a model looks only when something changed:
  - **A session watcher** samples the screen, an app or a window twice a second (640 px). On macOS the capture helper
    compares each sample with the previous one in memory (`capture --diff`) and says how much changed and where,
    without encoding an unchanged sample; on Windows and Linux the native capture says whether it changed. The window
    list adds windows opening and closing, focus moving and titles changing.
  - **A change gate** turns bursts of change into single events once the screen has been quiet for 600 ms (a screen
    that keeps changing reports every 3 s), and drops a blinking caret, the menu bar clock and changes too small to
    matter. Changes made while the agent acts are marked `cause: "agent"`.
  - **`live_watch` and `live_events`** (listed when a host turns live share on: `live: true`, `COMPUTER_USE_LIVE=true`
    or `computer-use-mcp-console --live`): start, move or stop the watch, and read what it saw, waiting for the next
    event (the changed region in screen points) and attaching a current frame when the model wants to look.
  - **A tiered driver in the console host** (`--live`, with an Anthropic API key): Claude Haiku 5.5, with thinking
    off and no tools, captions each batch of events from a frame and decides whether to escalate; Claude Opus 5.5
    answers what it escalates and everything the person types, with the desktop tools only for the person's requests
    (or for its own escalations too with `--live-act`; `--live-fast` runs it in fast mode). Both tiers are rate-limited
    per hour, back off on 429 and 5xx, and stop on a rejected key. Captions go to the console's activity feed, replies
    to the transcript, tokens to the meter.
  - **The console** gets a Watch button and a live view (at most a frame a second while something changes).
  - **A person stays in charge.** Watching shows on the status card ("Agent is watching this Mac", macOS, Windows and
    Linux cards), even when the agent only looks; Pause stops the sampling and no frame is served while paused; Stop
    ends the watch; a locked screen pauses it; nothing is sampled, and window titles are not reported, while a
    credential manager (`COMPUTER_USE_CREDENTIAL_APPS`) is frontmost. Frames and on-screen text are labelled untrusted
    to every model.
  - **Measured on macOS 26.2** with a 1280×800 frame behind a 5,000-token cached prompt
    (`scripts/bench-live-latency.mjs`): Haiku 5.5 with thinking off answers in 1.07 s at the median for $0.00023;
    Opus 5.5 at low effort in 2.89 s ($0.0097), 1.53 s in fast mode ($0.018). Live, from a build failure appearing in
    a watched window to Opus telling the person: 4.9 s (event 0.7 s, triage 1.5 s, Opus 2.7 s); a follow-up question
    answered in 3.1 s.
- `@anthropic-ai/sdk` is an optional dependency, loaded only by the live driver.

### Changed

- The watcher samples with ordinary captures under the cross-server lock instead of a persistent ScreenCaptureKit
  stream: while a stream ran, captures from other processes of the same helper hung and the stream stopped
  delivering frames until its process exited (measured 2026-10-25). The cause turned out to be one shared code
  identity (see the 7.7.0 fix below); a stream remains possible later, now that each server has its own.

## v7.7.0 (2026-10-25)

The 7.6.2 and 7.7 work orders from [the 2026-10-23 competitor study](docs/reviews/2026-10-23-competitor-study.md),
tracked in [`docs/specs/v7.7/tasks.md`](docs/specs/v7.7/tasks.md), and the fixes from a live check of every Windows tool
on 2026-10-25, tracked in [`docs/specs/v7.7/windows-fixes`](docs/specs/v7.7/windows-fixes/tasks.md). Those were
first numbered 7.7.1; 7.7.0 had not been published yet, so they ship in it. 7.6.2 was never released either; its fixes
ship here too.

### Added

- **A result contract on every action.** Each reply says what happened: `effect` (`verified`, `changed`,
  `no_visible_change` or `unverified`), `route` (`input`, `accessibility`, `window`, `script`, `system`, `clipboard`,
  `pointer_overlay`, `batch`) and, for input, `delivery` (`hid` or `pid`). Every refusal and every unverified result
  carries a `hint` (at most 240 characters) and a `next_call` that is always safe to run: a read-only tool this session
  can call. `verify: true` on the input tools captures before and after and reports `changed` or `no_visible_change`.
  Activations, `set_value` and clipboard writes are read back and report `verified`.
- **`run_steps`** (in `desktop`): up to 30 steps in one call. Every step is validated before any runs, the target is
  focused once, the batch stops at the first failing step and reports the rest as not run, and one capture can follow
  the last step.
- **A person's control by default.** The status card is on by default on macOS and Windows
  (`COMPUTER_USE_STATUS_CARD=false` turns it off; opt-in on Linux). On Windows it stays off inside `node --test` unless
  asked for, so a test run does not open a card per session, and it counts as launched only once its window has
  rendered: a PowerShell that exits first (a service or session-0 desktop, CI) or a card that never appears is reported
  in `control_status` and as a `doctor` warning instead. The emergency chord `ctrl+alt+escape` is armed by default on macOS and Windows
  (`COMPUTER_USE_EMERGENCY_CHORD` changes it or `off` disarms it). When the person moves the mouse deliberately, clicks
  or types during an action, the agent pauses with `taken_over` and resumes 5 s after they stop
  (`COMPUTER_USE_TAKEOVER=false` turns this off). A locked screen, a disconnected Remote Desktop session and the
  Windows secure desktop are refused by name (`screen_locked`, `session_disconnected`, `secure_desktop`). The display
  is kept awake while an agent works and released after ten quiet minutes (`COMPUTER_USE_KEEP_AWAKE=false`). After
  Stop, the card's Stop button reads Close: it dismisses the card and the agent stays stopped (the card used to stay on
  screen, with both buttons disabled, until the server exited).
- **A status card on Linux** (opt-in, `COMPUTER_USE_STATUS_CARD=true`): the macOS card's design and controls in GTK 3
  through python3-gi (`libexec/linux-status-card.py`), on X11 and on GNOME and KDE Wayland through XWayland. Instead of
  floating on top it is a dock window that reserves a strip on the right of the desktop (`_NET_WM_STRUT_PARTIAL`), so
  maximized windows shrink to make room; a fullscreen window still covers it. X11 cannot exclude a window from capture,
  so the card reports its rectangle and the session paints it grey in every capture (a new native `maskImage`),
  including a window capture that came back as the whole screen (always, on GNOME Wayland), and refuses pointer
  actions inside it with `status_card_protected` before anything is activated; its buttons are kept off the
  accessibility bus. A card that was killed or crashed leaves no grey box or refused area behind.
  `doctor` names a missing python3-gi or X display. Checked on GNOME 46 Wayland (a maximized window went from 1214 to
  842 px wide and back), xfwm4 and Openbox.
- **Windows geometry and capture.** The process is per-monitor DPI aware (v2), so input, window bounds, displays,
  captures and UI Automation share one physical coordinate space (`COMPUTER_USE_WINDOWS_DPI_AWARENESS=unaware` restores
  the old behaviour). A window capture tries `PrintWindow` (full content), then Windows.Graphics.Capture, then a crop of
  the screen flagged when the window is covered, and `BitBlt` last. A minimised window is refused by name. Every
  monitor can be captured (`screenshot {display_id}`). The reply names the method and the exact screen rectangle.
- **Faster macOS captures.** Full-screen `screenshot` and `zoom` go through ScreenCaptureKit in the capture helper
  instead of `screencapture` and `sips`. One helper per server stays running between calls (`serve`; stopped after
  30 s idle, `COMPUTER_USE_HELPER_SERVE=false` for a process per call). Measured on macOS 26.2: 62 ms per warm capture,
  112-128 ms per `screenshot` end to end, against 157-223 ms before. `display_id` works on macOS.
- **Linux backends.** Windows are listed through `swaymsg` on sway, `hyprctl` on Hyprland, GNOME Shell `Eval` where
  the shell still allows it, and `wmctrl -l -p -G` on X11 and XWayland, with real geometry. `grim -g` captures a window
  on wlroots compositors, and the XDG desktop portal is the Wayland screenshot of last resort. `doctor` reports
  `linux_backends`. See [`docs/specs/v7.7/wayland.md`](docs/specs/v7.7/wayland.md) for what is still missing and the
  libei plan.
- **Wayland input through the RemoteDesktop portal and libei** (GNOME 46+, KDE Plasma 6.1+). The person approves once
  in a system dialog and the choice is remembered; no root daemon, `ydotool` or `/dev/uinput`. Clicks, double and
  Control-clicks, held-button drags with modifiers, scroll, key combos, `key_down`/`key_up` and `type` all go through
  it. `COMPUTER_USE_LINUX_INPUT` (`auto`, `libei`, `ydotool`, `xtest`) picks the route; on Wayland `auto` refuses with
  the fix rather than sending XTEST events only XWayland windows would get. `LIBEI_SOCKET` connects to an EIS socket
  directly, without the portal. Typing maps characters on a US layout.
- **Taking over pauses the agent on GNOME Wayland too.** No program sees global input there, so the monitor reads
  Mutter's idle clock and sets aside the agent's own input; it needs about 300 ms of sustained input.
- **`open_application` starts a Linux app that is not running** from its desktop entry with `gio launch`, found by id,
  snap or Flatpak id, program or name across the XDG, snap and Flatpak directories. A window it can list is activated;
  a native Wayland window GNOME will not list is reported launched and unverified. `discover_applications` reads the
  same directories, so the snap Firefox on Ubuntu is found.
- **Linux desktops in CI.** `scripts/ci-linux-desktop.sh` runs `scripts/linux-check.mjs` on Xvfb with xfwm4 or
  Openbox, or on headless sway, each with its own display, runtime directory and D-Bus bus; the `linux-desktops` job
  runs Openbox and sway. xfwm4 is out of the job for now: on Xvfb its check never got past `doctor` in any CI run.
  libei is tested against an in-process EIS server.
- **A native package per platform, and a thin main package.** npm installs `@zavora-ai/computer-use-mcp-<platform>-<arch>`
  (darwin, win32 and linux on x64 and arm64), an optional dependency pinned to the same version that npm picks by `os`
  and `cpu`, so an install downloads one binary. The main package carries none, the way Claude Code, Codex and esbuild
  ship: 2.5 MB unpacked, against 10.8 MB for 7.6.1 with all six. An install with `--omit=optional` (or a lockfile made
  on another OS that left the platform package out) gets no addon, and the launcher exits 2 naming the package and the
  fix. CI packs the six from the tested build, installs them through a local registry on every test runner, attests
  them and stages them with the main package for approval ([`docs/NATIVE-PACKAGES.md`](docs/NATIVE-PACKAGES.md)).

### Changed

- The click aliases (`left_click`, `right_click`, `middle_click`, `double_click`, `triple_click`) are listed only in
  `full`. They remain callable in every profile. The default macOS list is 37 tools and 44,324 bytes (it was 40 and
  45,942). `full` is 78 tools and 82,698 bytes. Windows lists 33 and 76, Linux 33 and 68. A test now checks the counts
  in the docs.
- An unchanged capture returns a short text instead of the same image again; the image is re-sent after three in a row,
  with `resend: true`, or with `COMPUTER_USE_RESEND_UNCHANGED=true`.
- `scrape` fetches public addresses only. Every address a name resolves to is checked, and so is each redirect.
  `COMPUTER_USE_SCRAPE_ALLOW_PRIVATE=true` or `COMPUTER_USE_SCRAPE_ALLOWED_HOSTS` opt back in.
- Accessibility walks, element searches, menu bars, captures and (on Windows and Linux) activation run on a worker
  thread, so Stop, cancellation and other requests are answered while they run. Stop from the card lands in
  milliseconds: the control file is watched, not only polled.
- Arguments a model sends as text (`"[100, 200]"`, `"100,200"`, `"500"`, `"true"`) are accepted when the original
  fails its schema and the coerced value passes.
- `wait_for_text` polls with fast OCR and confirms the final read with accurate OCR; `wait_for_stable` honours
  `region` (`regionApplied: true`).
- UI Automation on Windows uses `CUIAutomation8` with a 2 s connection timeout and a 5 s transaction timeout. macOS
  accessibility walks use a 0.5 s timeout per message and a 5 s budget per walk (`timedOut`, `ax_timeout`).
- Every Accessibility remediation also names macOS 27's "Device Control and Data Access" row.
- CI: every job has a time limit (10 minutes for the Linux desktops, whose check also stops itself after 5), so a hang
  fails the run instead of holding it until the next push. The workflow's actions run on Node 24 (`checkout` 7,
  `setup-node` 7, `upload-artifact` 7, `download-artifact` 8, the attestations 4), and the release job keeps no
  dependency cache, since it holds an OIDC token.

### Fixed

- **Two sessions no longer stall each other's captures.** While a helper process holds a ScreenCaptureKit session, a
  capture in another process with the same code identity hangs until the first exits; a differently signed copy and
  `screencapture` are unaffected (measured on macOS 26.2). Every server ran the same compiled helper, so once 7.7's
  warm helper had captured in one session, every capture in another session waited 10 s and failed with `sck_timeout`
  for as long as that helper stayed up (30 s after its last call). Each helper instance now runs its own copy of the
  compiled helper, signed with an identifier of its own; copies are removed when their process exits, and copies left
  by a crashed process are removed by the next one. This is also what the 7.6 cross-server lock was guarding against
  (two processes of one identity); the lock stays as defence in depth.
- **`zoom` without a target cuts the region you named.** The region is in screen points, as `click` is, but it was
  cropped as pixels of the capture: on Linux, which scales that capture to 1024 wide, a region on a 1920-wide screen
  came from the wrong place (or off the image), and on a Retina Mac without the capture helper it covered a quarter
  of the area. It is now scaled into the capture.
- **`run_progress {capture: true}` attaches a current frame on a still screen.** The console's capture went through
  the unchanged-capture text reply, so three captures in four attached nothing and the run console kept showing the
  old frame and its time. It now always sends the image (`resend: true`).
- **Linux accessibility on GTK 4, and the focused element** (issue #21). `find_element`, `click_element`,
  `set_value`, `press_button` and `fill_form` walked 10 levels of the AT-SPI tree, and GTK 4 puts its controls 15 to 20
  levels down, so every search of a GTK 4 window failed with "AT-SPI search truncated". A search now walks up to 30
  levels and 3,000 nodes; `get_ui_tree` still honours `max_depth`. `get_focused_element` works on Linux (it answered
  "unavailable on this Linux backend"): the bridge looks in the window the window manager reports as focused, then in
  any frame AT-SPI says is active, skipping off-screen helper windows (xfwm4 keeps a 5x5 one that claims focus).
- **Stopped gestures release what they pressed.** Releases bypass the emergency latch; all three mouse buttons are
  tracked on every platform, and the latch releases every held button and key (Linux released nothing before).
  `hold_key` validates every key before pressing any and is now press, an awaited timer and release, so Pause, Stop
  and cancellation reach it at once. F13-F20 work on Windows and Linux.
- macOS: the last key-up and mouse-up of a chord carry no modifier flags; `type` stopped part-way says how far it got;
  typing never splits a surrogate pair; the activity tap re-enables itself after the system turns it off; `pbcopy` and
  `pbpaste` run with a UTF-8 locale.
- Windows: absolute input is normalised over the virtual desktop; input blocked by UIPI is an `input_blocked` error,
  not success; newlines in `multi_edit` are typed as Enter; PowerShell output is UTF-8 and decoded across chunks;
  `prepare_display` minimises only app windows and `unhide_app` restores exactly those; the user-active guard ignores
  zero-length mouse moves; captures check every GDI result and copy the first duplicated frame before using it.
- **`left_mouse_down` / `left_mouse_up` act at their `coordinate`.** Windows ignored the coordinate (no
  `MOUSEEVENTF_MOVE`), so the press or release landed wherever the cursor already was.
- **`notification` works when PowerShell 7 is installed.** It used the server's PowerShell, which prefers `pwsh`, and
  the toast types load only in Windows PowerShell 5.1; it now always runs `powershell.exe`.
- **`registry set` creates a missing key** (and its parents) before setting the value, as the AGENTS.md example
  expects. `registry` and `notification` errors are one plain line (`registry set <path> failed: <reason>`) instead of
  PowerShell's `#< CLIXML` serialization with colour codes.
- **`get_active_space` works on Windows.** It returns the desktop's GUID string, which the output schema (a number)
  rejected; Windows now registers a schema that takes the string. Other platforms keep theirs unchanged.
- **Every role `get_ui_tree` reports can be searched for on Windows.** `AXGroup` finds panes as well as groups,
  `AXRadioButton` finds tab items, and `AXWebArea` and `AXUnknown` filter instead of matching every element. A role
  Windows does not report is refused with `unknown_role`, `valid_roles` and `similar_roles` (it used to match
  everything); `fill_form` reports it per field.
- **Tests and scripts on Windows:** three macOS/Linux-only tests and one Rust test skip on Windows, so `npm test` and
  `cargo test` are green there; `scripts/live-windows.mjs` uses the `full` profile its admin and scripting checks need.
- **`process_kill {mode: "list"}` on Windows reads `tasklist`** instead of starting PowerShell for `Get-Process`. A cold
  PowerShell start took over 30 s on the Windows arm64 CI runner, which kept `main` red after #44. The result has the
  same shape (`Id`, `ProcessName`, `MemMB`, largest first, `limit` honoured) and is now always a JSON array.
- The read-only modes of `filesystem`, `registry` and `process_kill` no longer take the cross-process desktop lock or
  wait on the person's pause: a search used to fail with `locked_by_pid` while another server typed. Approval policy
  still applies to the tool.
- Long text is typed instead of pasted when the clipboard holds an image, a PDF or files, so the paste's save and
  restore never turns them into empty text. A cancelled screenshot never falls through to a second capture.
  `run_script` completes 500 ms after the script exits even when a grandchild holds its pipes. `filesystem` search is
  asynchronous, so cancellation and progress reach it.
- The agent pointer overlay is left out of every capture (`NSWindowSharingNone`, `WDA_EXCLUDEFROMCAPTURE`).
- Linux: X11 windows reported 0,0 sized 0x0; a missing `wmctrl`, `xdotool` or capture tool returned empty results and
  now names the package to install; shell-outs never inherit the MCP stdout; captures honour JPEG quality and no
  longer read back an empty file after `scrot` wrote beside it; `doctor`'s platform check passed only on macOS and
  Windows.
- **Release staging skips the native packages when the main version is already on npm**, tolerates a version already
  staged and awaiting approval, and warns instead of failing on a published native whose bytes differ (Windows builds
  are not reproducible). The first release of a native package with no `NPM_NATIVE_STAGE_TOKEN` stops before
  anything is staged and names the secret (trusted publishing cannot create a package name; npm only said
  `ENEEDAUTH`). `build:ts` runs `tsc` through Node (no `npx.cmd`), and `npm run build` uses a portable
  `scripts/build-native.mjs`.
- **A Linux tool can no longer hang a call.** Every tool the server runs on Linux is stopped after a time limit (60 s;
  10 s for a capture tool), so one that waits for something that never comes is an error naming it. X11 captures read
  the root window through Xlib (`XGetImage`, cut to the window when one is named) and need no capture tool; `scrot`,
  `gnome-screenshot` and ImageMagick's `import` remain the fallback. Found because the xfwm4 CI check sat for hours
  with `import` running; with the Xlib capture it still never gets past `doctor` there, so that hang is not
  understood yet and xfwm4 is out of CI.
- **Linux without an X display reports its screen size** from the compositor (`swaymsg`, `hyprctl`), so screenshots work
  on sway and Hyprland without XWayland. An xfwm4 desktop with no windows yet lists none instead of an error, a missing
  window manager is named, and `doctor` names the capture tool that is really used (grim only on Wayland).

## v7.6.1 (2026-10-11)

The 7.6.1 list from [the 2026-10-11 review](docs/reviews/2026-10-11-end-to-end-review.md) §7, tracked in
[`docs/specs/v7.6.1-fixes/tasks.md`](docs/specs/v7.6.1-fixes/tasks.md), plus the first cross-platform desktop status card.

### Added

- **A desktop status card** (`COMPUTER_USE_STATUS_CARD=true`; opt-in in this release): a small always-on-top panel on macOS
  (a Swift `NSPanel`, compiled on first use like the capture helper) and Windows (PowerShell and WPF, the lineage of
  PR #40 by [@ShakeCrane](https://github.com/ShakeCrane)) that says an agent is driving the machine, how long for, what it
  is doing (the tool, its key argument, the app and the window the server resolved; typed text is never shown) and the
  last few actions, with **Pause / Resume** and **Stop**. Pause refuses new mutations with `paused_by_user` and aborts
  the one in flight; reads keep working. Stop does the same for the rest of the session and trips the native
  emergency-stop latch, so actuators stop mid-gesture. The card is excluded from screen capture on both platforms
  (`sharingType = .none`, `WDA_EXCLUDEFROMCAPTURE`), so the agent never sees its own controls, and it watches the
  server's pid, so a crashed server leaves nothing on screen. It also shows when the agent is waiting for the person to
  stop typing (`user_active`) or for an approval.
- **`control_status`** (core, read-only): the state the card drives (`running | paused | stopped`, since when, what the
  agent is waiting on), for a model that just received `paused_by_user` or `stopped_by_user`. `doctor` reports
  `status_card`; the instructions explain the two refusals.
- `unhide_app` is in every profile (it was `ax` only), because `focus_strategy: "prepare_display"` on every input tool
  in `desktop` could hide the person's apps with no tool to restore them. Apps still hidden when the session ends are
  restored automatically. The default macOS list is 40 tools (36 on Windows and Linux).

### Fixed

- **`screenshot {full_screen: true}` now captures the screen.** It was advertised in 7.6.0 and never read; with a session
  target set the call captured the target window.
- **Unknown arguments are refused by name** (`invalid_arguments` with the nearest declared name) instead of being dropped
  silently, which sent a `taget_app` typo's input to the wrong window. The click aliases keep accepting `click`'s
  targeting; `approval_token`, `scroll.delta_x/delta_y`, `left_click_drag.path` and `filesystem.include_digest` stay
  accepted as undeclared arguments.
- **The `click_element` coordinate fallback goes through the input handler**, so the user-active guard and coordinate
  validation apply to it; it used to post a real click past both.
- **Sensitive-label redaction matches whole words.** "Shipping address", "Compass", "Pinned tabs", "Opinion" and
  "Passport number" keep their values; passwords, PINs, one-time codes and secure fields are still blanked. The audit
  redactor no longer treats `shipping_address` as a PIN.
- `scroll` (HID path), `left_mouse_down`, `left_mouse_up`, `multi_select` and `multi_edit` validate coordinates like
  `click`.
- **Actions that did nothing are errors:** `open_application` with `activated: false` (`activation_failed` with a
  reason), `hide_app` and `unhide_app` with no such app (`app_not_found`), `activate_window` with no such window or
  one that did not come to the front (`activation_failed`).
- macOS `activate_window` polls the frontmost process until the timeout and reports `not_frontmost` when the raise did
  not take; it used to report `activated: true` whatever happened. Windows `write_clipboard` reports a failed
  `SetClipboardData` instead of leaving the clipboard empty and saying "Written"; Windows UIA `click_element` and
  `press_button` report a failed `Invoke`/`Toggle` instead of `performed: true`.
- The Swift capture helper compiles without the first caller's abort signal, so a cancelled first OCR call no longer
  caches "swiftc failed" for ten minutes.
- Windows `get_app_capabilities` reports `accessibility: { nodes, hasControls }` like macOS; `click_text` refreshes the
  desktop resources like the other actions; a session created without a profile reasons about `desktop`, not `full`;
  the instructions honour the registry's platform.
- **The run console host validates Host and Origin on every route** (they covered `/mcp` only), requires
  `application/json` on POST bodies and caps them, sends `frame-ancestors 'none'` and `nosniff`, and the page accepts
  `postMessage` only from its own iframe. Any web page the person had open could capture the screen through `/driver`
  or append a "user" turn through `/rpc`.
- **`run_say` no longer takes a `role`**: the model could pass `"user"` and plant an instruction the next turn would
  obey as the person's. User turns come only from the console page.
- The instructions and the skill say what results verify today: pid deliveries report a verification; every other action
  result says what was sent, not what happened. They used to describe the unshipped `effect` field.

### Changed

- `package.json` ships `dist/` as a directory. The hand-written list of modules left PR #40's new module out of the
  tarball while every test job stayed green; a packaging test now asserts every runtime import inside `dist` resolves.
- The release workflow skips with a warning when the version is already staged and awaiting approval (it failed with
  E409 and the next push staged the same version twice).
- The Linux CI test job runs the input smoke test under Xvfb with `xdotool`, `wmctrl` and `xclip` installed. It used to
  pass with no X server because the native layer returned silently; coordinate validation now needs a display, so the
  clicks are real.

## v7.6.0 (2026-10-09)

The design pass and the defect fixes from the 2026-10-09 reviews
([review](docs/reviews/2026-10-09-desktop-control-review.md), [second pass on the design](docs/reviews/2026-10-09-design-second-pass.md),
spec [v7.6 R7](docs/specs/v7.6-honest-actions/requirements.md)). Measured on the live server before the change: the default
`tools/list` was 73 tools and 112,727 bytes (about 30k tokens); half of the schema bytes were the same seven targeting
parameters repeated on every input tool.

### Changed

- **The default profile is `desktop`** (core plus the OCR and wait tools and `agent_pointer`); `COMPUTER_USE_PROFILE=full`
  lists everything as before. On macOS the default list is 39 tools and 45,942 bytes on the wire (about 12k tokens);
  `full` is 84,037 bytes, down from 112,727.
- **Tools that do not exist on a platform are neither listed nor callable there** (`registry` and `notification` on
  macOS and Linux, the OCR tools off macOS, Spaces on Linux). They used to be listed and fail with `platform_unsupported`.
- **One `click`** (`button: left|right|middle`, `count: 1|2|3`, with the usual targeting and `delivery`). `left_click`,
  `right_click`, `middle_click`, `double_click` and `triple_click` remain callable as thin aliases; they still accept
  `target_app`, `target_window_id`, `delivery` and `force`.
- **Shared parameters are described in one sentence each** (`target_app`, `target_window_id`, `target_title`,
  `focus_strategy`, `force`, `delivery`); the guidance moved to the server instructions and `get_tool_guide`.
- **`approval_token` is no longer advertised on mutating tools' schemas.** It is accepted in the call's
  `_meta["computer-use/approval_token"]` and, for compatibility, as an undeclared argument. Policy behaviour is unchanged.
  `COMPUTER_USE_ADVERTISE_APPROVAL_TOKEN=true` restores the old schemas.
- **Two `_meta` fields per tool** (`computer-use/focusRequired`, `computer-use/mutates`); `get_tool_metadata` still returns
  the full set. `COMPUTER_USE_FULL_WIRE_META=true` restores all seven.
- **Server instructions are generated per platform and profile from the catalog** and describe this release: route
  order with OCR for self-drawn apps, the user-active guard and `delivery`, waits, the session target. The v7.0 text told
  every host to prefer the accessibility tree, which is empty on Unreal and Blender.
- `read_window_text` lines carry `box` (window points) and the result carries the window's screen origin once; the
  per-line `screen` rectangle is gone (it doubled the geometry bytes).
- `get_app_capabilities` reports what the accessibility tree contains (`accessibility: { nodes, hasControls }`) instead
  of `accessible: true` for any app with a window.

### Added

- **`set_target` / `get_target`:** the session target made explicit, so input and capture tools can omit targeting.
- **`wait_for_text`** (macOS): wait until text appears in a window, or disappears with `gone: true`, by on-device OCR.
- **`wait_for_stable`** (macOS): wait until a window stops changing (consecutive captures identical for `quiet_ms`).
  `region` is accepted and reported as `regionApplied: false` until the capture helper gains a crop; the whole window is hashed.
- `screenshot` `full_screen: true` captures the whole screen even when a session target is set.
- Every tool has a `job` (`observe`, `act`, `semantic`, `script`, `admin`, `browser`, `spaces`, `meta`) in the catalog,
  and `tools/list` has byte budgets under test on the real transport (`desktop` 48,000, `full` 88,000).

### Fixed (from the 2026-10-09 review)

- **Two ScreenCaptureKit captures at once no longer hang.** Measured while testing the new waits: fifteen sequential
  capture-helper runs passed, two side by side both stalled until killed, and the wrapper then reported the killed
  helper as a silent `exit 1`. Helper runs are now serialised within a server and across servers (an advisory lock in
  `~/Library/Caches/computer-use-mcp/helper.lock`, taken over from a dead process, waited for from a live one, then
  `helper_busy`); a helper killed by the timeout is reported as `helper_timeout` with the duration; and the helper itself
  turns a ScreenCaptureKit stall into an `sck_timeout` error after 10 s instead of hanging. Found live on 2026-10-09.

- **The user-active guard no longer refuses the first input call of a fresh server.** The passive HID tap stamped
  "last physical input = now" when it installed, so any guarded call in the next `COMPUTER_USE_USER_IDLE_MS` was refused
  with `user_active` and nobody at the keyboard (PR #35's macOS smoke test failed exactly there). The clock is now seeded
  from the system's HID idle counter (`CGEventSourceSecondsSinceLastEventType`), so the first reading is the user's real
  last input.
- **`process_kill` can't broadcast.** `pid` must be 2 or more (`kill(2)` with 0, 1 or a negative pid signals a process
  group or every process the user owns); a `name` is matched exactly (`pgrep -x`, `pkill -x`) and an ambiguous match is
  refused with `ambiguous_name` unless `all: true`.
- **`process_kill` `mode: list` on Windows** gives `Get-Process` 30 s instead of 10, reports a timeout as `timeout` with the
  duration (it used to come back as an empty error text), and honours `limit`. A cold CI runner hit the old bound.
- **`hold_key` is capped at 10 s** (schema and handler). The hold sleeps on the server thread, so an unbounded duration
  froze every other tool; the result says when it was capped.
- **Start-up no longer dies silently.** Empty or non-numeric `COMPUTER_USE_MAX_TASKS`, `COMPUTER_USE_TASK_TTL_MS` and
  `COMPUTER_USE_TASK_POLL_INTERVAL_MS` fall back to their defaults with a stderr note instead of throwing at import;
  unhandled promise rejections are logged to stderr instead of ending the process; the stdio entry check also accepts
  the real path of the module (bin symlinks).

- **macOS permission failures are named and refused rather than silent** (contributed by
  [@swiftkimani](https://github.com/swiftkimani), [#34](https://github.com/zavora-ai/computer-use-mcp/pull/34)):
  - **Input was silently dropped without Accessibility.** macOS discards `CGEventPost`
    from a process that is not trusted for Accessibility and reports nothing, so
    `left_click`, `type`, `key`, `scroll` and every drag tool returned success while
    nothing happened on screen. Reproduced by running the native module under launchd
    as an untrusted process: `mouseMove` left the cursor exactly where it was. Every
    input entry point now refuses with `accessibility_permission_denied` and names
    the setting to enable.
  - **`doctor` passed Accessibility and Screen Recording it did not have.** The
    Accessibility check detected the frontmost app, which needs no permission, and
    the capture check accepted any image, which on some releases is a windowless
    wallpaper. Both now ask TCC through the native module, so `ok: false` means what
    it says. A native binary without the probe keeps the behavioural checks.
  - **`screencapture failed` now says why.** A capture that fails without Screen
    Recording returns `screen_recording_permission_denied` with the setting to
    enable; any other failure carries the exit status and stderr. The child no
    longer inherits the server's stdio, so nothing it prints can reach the MCP
    stdout channel.
  - **`run_script` names Automation.** An Apple event refused with `-1743` appends
    `automation_permission_denied` and the application to allow, instead of leaving
    the agent to rewrite a script that was never the problem.
  - **The native pointer overlay flipped against the focused display.** The
    CoreGraphics-to-AppKit conversion used `NSScreen.mainScreen`, which follows
    keyboard focus; both coordinate spaces are anchored to the primary display, so
    the dot landed in the wrong place on a second monitor. It now uses the primary
    display's height.
  - In 7.6.0 the same check covers the paths added since the fix was written: `delivery: "pid"` clicks, scrolls,
    keys and text, and `type mode: "keys"`.

### Added (from the 2026-10-09 review)

- **`dist/launch.js`, the self-checking launcher** (now the package `bin`). It imports only Node built-ins, checks that
  `node_modules`, `dist/server.js` and the native addon are present, prints the fix (`npm ci`, `npm run build:ts`,
  `npm run build:native`) to stderr and exits 2 when they aren't, and otherwise loads the server. Found when the
  workspace's `node_modules/` was deleted and every start since 2026-10-04 ended as "connection closed" with no reason
  visible to the host.
- **Non-destructive TypeScript build:** `build:ts` compiles into `dist.next` and swaps it in, so a server starting
  mid-build still finds `dist/`.

### Documentation

- **Cursor setup, and which app owns the macOS permissions** (contributed by [@swiftkimani](https://github.com/swiftkimani), [#34](https://github.com/zavora-ai/computer-use-mcp/pull/34)). `AGENTS.md` gains a
  Cursor section (`~/.cursor/mcp.json` or a project's `.cursor/mcp.json`, the
  approval prompt, profiles through `env`). It also states the rule the fixes
  above make visible: macOS attributes Accessibility, Screen Recording and
  Automation to the app that launches the server, so an IDE host must be granted
  them itself, and `doctor` has to run from inside that host to report them.

## v7.5.0 (2026-10-01; shipped as part of v7.6.0, never published on its own)

Work beside a person instead of over them, and read apps that draw their own UI. Every
change came from building a game with Unreal and Blender, where the agent stopped using
this server. See [the release notes](docs/releases/v7.5.0.md).

### Added

- **`read_window_text`** (macOS) — a window's text by on-device OCR (Apple Vision), each
  line with its box in window points and screen points. Works where `get_ui_tree` is empty
  (Unreal, Blender, games), on covered windows, without activating anything. No network.
- **`click_text`** (macOS) — find text by OCR (`exact`, `contains` or `regex`, `nth` match)
  and click its centre; returns what it matched.
- **`wait_for_window`** — returns as soon as an app's window appears (optionally of a kind,
  or with a title), or disappears with `gone: true`; polls every 250 ms, honours cancellation.
- **Window kinds** — `list_windows` labels each window `main`, `document`, `dialog`, `panel`,
  `toast` or `other` (AX subrole when available, geometry otherwise), with `area` and `kindSource`.
- **`delivery: "pid"`** (macOS) on `key`, `type`, the click tools, `scroll` and `click_text`:
  events go to the target process with `CGEventPostToPid` — no activation, no cursor movement.
  `delivery: "auto"` (default) uses it while the user is active for apps where it was seen to
  work. Outcomes are recorded per app and per input class and reported by `doctor` and
  `get_app_capabilities`.
- **User-active guard** — a call that would activate an app or post keyboard/mouse input within
  `COMPUTER_USE_USER_IDLE_MS` (default 4000 ms) of physical input returns `user_active` (how long
  ago, what it would have done, what to do) unless it passes `force: true`. Reads are never blocked.
- **`type` `mode: "keys"`** — each character as a key-down/up of its virtual key, from the current
  keyboard layout, so key bindings (a game console) receive it.
- **Key names** — `grave`, `backtick`, `tilde`, `minus`, `semicolon` and the rest of the punctuation;
  an unknown name is refused with the list of valid ones.
- **`target_title`** on `screenshot`, `zoom`, `snapshot` and the OCR tools; `zoom` takes a target
  window and a window-relative region.
- `doctor` checks `agent_helper`, `user_active_guard` and `pid_delivery`.

### Changed

- Window screenshots on macOS 14+ use ScreenCaptureKit through a small Swift helper compiled on
  first use (`~/Library/Caches/computer-use-mcp/`): the window alone, without its shadow, so the
  reply states an exact image-to-screen mapping. `screencapture` remains the fallback.
- `key` resolves names before acting: `page_down` reaches the native layer as `pagedown` and
  `period` as `.` (previously silently ignored).

### Fixed

- `screenshot {target_app}` captured the app's frontmost layer-0 window — for the Unreal Editor a
  352×81 notification toast — instead of its main window.
- `key` had no name for the grave/backtick key, and `type` could only send Unicode text, so a
  game's console could not be opened.

## v7.4.0 (2026-09-12)

Read the browser the person is already signed into, watch what a run costs, stop it,
and keep the conversation across a restart. See [the release notes](docs/releases/v7.4.0.md).

### Added

- **`browser_tabs`, `browser_page_text`, `browser_find`** — read the browser already
  open rather than a fresh one. `browser_find` returns an element's position in
  **logical screen coordinates ready for `left_click`**, which is the point: a capture
  is scaled 2.5× down and a form field is about 35 pixels tall, so an estimated click
  misses. Verified by signing into a dashboard in three calls, where estimating from a
  screenshot had taken more than thirty and never succeeded.
  - Three tiers, probed per call: tab titles and URLs need nothing on macOS; the live
    DOM needs either Apple-event JavaScript, whose absence returns a nameable `-1723`,
    or a DevTools port. Nothing here enables a browser setting or launches a browser
    with a debug port — both weaken it for every other local process, indefinitely,
    with nothing on screen to show it happened.
  - Off by default behind `COMPUTER_USE_BROWSER_DOM`, because a browser holds live
    sessions: closer to `run_script` than to `screenshot`. Credential-store hosts are
    refused, page text is labelled untrusted, and URLs are redacted — including
    secrets nested inside an encoded `redirect=`, which a live tab was carrying.
- **`run_spend` and a cost meter** — calls, tokens in and out, cache hit rate and
  reasoning tokens. Money only when `COMPUTER_USE_PRICE_INPUT` / `_OUTPUT` are set;
  a rate baked into the server would be stale within a quarter, and a wrong cost is
  worse than none. Reasoning is priced with output, because that is how it bills.
- **`run_cancel` and a stop control** — cooperative, and named to say so. A page cannot
  recall a model call in flight, so the flag appears in every run tool reply and the
  agent stops cleanly. The button reads "Stopping…" rather than claiming the run ended.
- **`COMPUTER_USE_RUN_STORE`** — run state across a restart, so the transcript a person
  steers with is not lost with the process. Frames are never written: a 300,000-byte
  capture leaves a 472-byte file, and a reloaded run honestly shows no frame until the
  next capture.
- **A configurable console header.** The console is generic; only its header named one
  use case. `runConsoleHtml(brand)`, plus `--brand` and `--credits`. The default is
  asserted byte-identical to what shipped before.

### Fixed

- **Unanswered messages could be erased.** Detecting pending work as "the last message
  is the person's" was falsified by the agent's own narration: a `run_progress` call
  appends an agent message, so a question typed mid-run stopped being last and became
  invisible. Messages now carry stable ids and the run holds an acknowledgement cursor
  that never moves backwards.
- **A capture's coordinate mapping is now stated.** The reply used to be the bare string
  `1024x432`, leaving every agent to infer the mapping — and they infer it wrong, one
  missing a form's fields by 15, 50 and 77 pixels. It now names the mapping and flags
  the two cases that mislead: a window capture includes the window's shadow, and a
  window that cannot be captured silently becomes a screen capture.
- **`key` no longer accepts text.** An agent with no `type` tool spelled a URL out one
  keystroke at a time against an error that only said `Unknown key in combo`. Every
  real combination still passes, including `shift+;` and `ctrl+win+f4`.
- **`scrape use_dom` no longer advertises what it never implemented**, and its error
  names the alternative.
- **The Blender recorder works on another machine.** The capture device was hardcoded to
  AVFoundation index 1, correct here only because device 0 is a virtual camera; it now
  discovers the screen. The crop converts logical points to capture pixels, so a Retina
  display no longer records a quarter of the intended area. Shutdown is bounded, and a
  failure restores the applications it hid.

### Changed

- **The skills state goals and measured facts, not steps.** Prescriptive guidance made an
  agent *slower* than none — a pixel-by-pixel login recipe was worse than no recipe.
  354 lines became 130; everything cut was a recipe, everything kept is a measurement.
- 70 tools by default, 78 with the run console. 435 tests.

## v7.3.0 (2026-09-11)

The run console shows what an agent is thinking and every call it makes, accepts an
image to work from, and can read the web. See [the release notes](docs/releases/v7.3.0.md).

### Added

- Activity feed on a run: `thought`, `tool` and `result` events with per-call
  timings, rendered live in the console. Reported by the host driver rather than
  self-reported by the model — a driver already sees every streamed token and every
  tool call, so the feed is complete and costs no extra model calls, where a model
  asked to narrate its own tool use gives a partial account. Bounded at 400 events
  and deliberately excluded from agent-facing replies, since handing an agent a
  record of what it just did is both large and circular.
- Image attachments. A person can attach a PNG, JPEG, WebP or GIF to any message,
  including the first. The host writes it to disk and records only metadata and a
  path, so run payloads stay free of base64. `run_attachment` returns the picture to
  the agent as a real image block **and** the path it is saved at, which is what lets
  Blender open it as a reference image or a texture rather than the agent modelling
  from its own description of the picture.
- `web_search`: ranked results with titles, URLs and snippets, taking the default
  profile from 66 to 67 tools. Executes locally, so it works with any model rather
  than only those whose provider offers a server-side search tool. Providers are
  pluggable through `COMPUTER_USE_SEARCH_PROVIDER` (`brave`, `tavily`, `serper`,
  `duckduckgo`) with `COMPUTER_USE_SEARCH_API_KEY`; with no key it falls back to
  DuckDuckGo's HTML endpoint so the tool works out of the box, and says plainly that
  the page carries no compatibility promise. Pair it with the existing `scrape` to
  read a result.

### Changed

- The console treats `planning` as a busy state. Every activity affordance — the
  spinning mark, the pulsing pip, the typing dots, the frame sweep and the LIVE
  badge — was bound to `working` only, so a run sat visibly dead while the agent
  composed its first plan. On a long request that is minutes of a console that looks
  broken while it is in fact thinking.
- The console's left column now carries the conversation, a collapsible activity
  feed and the composer; the composer gained an attach button.

### Fixed

- Uploaded filenames are reduced to a single dot-free path segment, so no attachment
  is ever written under a name containing `..`. It was not exploitable — the name was
  always joined to a host-chosen directory — but a file called `my-ref-..-shot.png`
  is a trap for anything that later parses it.

## v7.2.0 (2026-09-10)

Application discovery, an agent run console a person can watch and steer, pointer
gestures for applications with no accessible controls, optional desktop/browser/runtime
services, persistent Tasks, Responses showcases, efficiency and authorization
improvements, and documentation cleanup.
See [the release notes](docs/releases/v7.2.0.md).

### Added

- Agent run console (`COMPUTER_USE_PROFILE` unaffected; opt in with
  `runConsole: true`): five tools — `run_start`, `run_plan`, `run_progress`,
  `run_say`, `run_console` — plus an MCP App at `ui://computer-use/run-console/v1`.
  An agent declares a plan, marks one task active at a time and attaches captures
  as it works, so a person watches the work instead of reading tool calls. The
  transcript doubles as the steering channel: a `user` turn is returned by every
  run tool, so an agent mid-task sees a new instruction without polling.
- `computer-use-mcp-console` binary: a loopback host that serves the console UI,
  the MCP Apps `postMessage` bridge and a real `/mcp` endpoint from one process, so
  the browser and the agent read the same run. Runs a scripted walkthrough by
  default — real captures, written words — so the console can be seen working with
  no API key; `--no-demo` waits for a live agent instead.
- `ServerOptions.runStore`, so a shared run store can be injected. The HTTP handler
  builds a server per request, and without this every request began with an empty
  transcript and no run was findable twice.
- `mouse_drag` tool: press a chosen button, move through interpolated waypoints and
  release, optionally holding modifiers for the whole gesture. Applications that
  draw their own interface expose no accessible controls and navigate by
  button-and-modifier gestures — a 3D viewport orbits on middle-drag, pans on
  shift+middle, zooms on ctrl+middle — none of which the single-button
  `left_click_drag` could express. Verified against Blender, whose accessibility
  tree contains six nodes and no controls.

- DeepSeek Flash vision example under `agents/deepseek-agent`: `vision.mjs` asks a
  single question about a capture (describe a screen, transcribe a window, read a
  chart, diff two captures, or use an externally hosted image) and `agent.mjs` runs
  the full MCP tool loop with image feedback. DeepSeek accepts images in user
  messages only, so tool screenshots are moved out of the `tool` message into a
  following user message; the per-image, per-request and dimension limits are
  checked locally rather than surfaced as a 400.
- Long-running DeepSeek Flash ledger showcase (`agents/deepseek-agent/showcase.mjs`):
  a receipt whose text exists only as canvas pixels, transcribed into a form and
  scored by a local host that never reveals the answers. Prompt-driven, with
  `--receipt random` pulling a real receipt from Wikimedia Commons. `record.mjs`
  captures a run, cropped to the app window.
- `deepseek-flash` screenshot provider preset at 1280px. The model rescales every
  image to roughly the pixel count of 1300x1300 and caps it at 1024 tokens, so a
  wider capture costs upload bytes without adding detail.

### Fixed

- `computer-use-mcp-http` starts when invoked through its installed binary. npm
  installs a bin as a symlink under `node_modules/.bin`, so `process.argv[1]` was
  the link while `import.meta.url` was the real file; the entrypoint comparison was
  false for every packaged invocation and the command exited successfully without
  serving anything. `isModuleEntrypoint` compares resolved real paths, and both the
  HTTP runner and the new console host use it.
- Arguments are validated against the advertised input schema at the MCP boundary, and
  schema defaults now reach handlers. Previously a declared `.default()` was advertised
  but never applied, so `snapshot` returned an unrequested UI tree and `multi_select`
  was non-additive despite `press_ctrl` defaulting to `true`.
- Malformed arguments return a structured `invalid_arguments` result naming each
  offending path, instead of a JSON-RPC internal error carrying a raw validation dump.
- `multi_select` holds the modifier across each click through a new native additive
  click, rather than tapping it once beforehand where it selected nothing.
- `run_script` is checked against the sensitive-app and blocked-app lists by script
  body. It has no target argument, so those rules previously had nothing to match and
  a script could drive a credential manager ungated.
- The approval token is compared in constant time.
- Audit records drop sensitive values outright. They previously stored an unsalted
  SHA-256 digest and the plaintext length, which is recoverable for short secrets.
  Text digests in audit records are now keyed per session. The audit directory and
  file are created with owner-only permissions.
- The cross-process session lock records a renewed lease. A crashed holder whose PID
  the operating system recycled previously wedged every mutating tool indefinitely, and
  a reclaimer that crashed mid-recovery left a guard file that disabled stale recovery
  permanently.
- `resize_window` quotes `window_name` for PowerShell and AppleScript instead of
  interpolating it, and reports `platform_unsupported` on Linux rather than emitting
  AppleScript that has no interpreter there.
- `destroy_space` accepts the GUID string that `create_agent_space` returns on Windows.
- Tools without an implementation on the running platform return a structured
  `platform_unsupported` result naming the supported platforms and the alternative.
- `select_menu_item` accepts `focus_strategy`, so the documented `prepare_display`
  recovery path works for menu selection.
- `filesystem` operates on the path the root check canonicalized, closing the window
  where a symlink swapped in after the check could redirect the syscall outside the
  configured roots. With no boundary configured the caller's path is used unchanged.
- The loopback HTTP request handler and the v7.1 `oninitialized` hook contain their own
  async failures. Both were passed as promise-returning callbacks where a void return
  was expected, so a rejection became an unhandled rejection rather than a served error.

### Changed

- `ServerOptions.session` is documented as a supported way for a host to share one
  desktop session across the per-request servers the HTTP handler builds, rather
  than only a test seam.
- `run_progress` returns a fresh capture as an image block, so one call both shows
  the person the frame and lets the agent look at it. Agent-facing run replies now
  describe the stored frame instead of repeating its base64: a reply that carried
  ~150 KB of unreadable pixels on every plan, progress and message call is now
  under 6 KB. `run_console` still returns the bytes, because the page draws them.
- `run_plan` inherits nothing when the run has already finished. A plan declared
  after `done` or `failed` is the next thing the person asked for, so reusing an
  obvious task id like `capture` between requests no longer shows the new step as
  already complete.
- `AGENTS.md` documents the permissive default security posture explicitly and every
  `COMPUTER_USE_*` variable, and its client examples and platform table now match the
  implementation.
- CI runs `cargo test` and a correctness/suspicious `clippy` gate on macOS, Windows and
  Linux hosts, plus a type-aware ESLint gate (`npm run lint`) focused on unhandled
  promises, unused code, and undocumented empty catches.

### Removed

- Dead `displayClient` helper in the Tasks manager and an unused profile lookup in the
  tool registry.

## v7.1.0 (2026-08-23)

Additive MCP capability release. All 64 v7 tool names and input schemas remain stable.

### Added

- Negotiated MCP client roots, enforced together with `COMPUTER_USE_FS_ROOTS`.
- Resource subscribe/unsubscribe and state-derived update notifications.
- Readable filesystem `resource_link` results and a root-confined filesystem resource template.
- Disclosure-safe MCP logging with SDK log-level handling.
- Exact-scope form elicitation for one-shot policy approvals.
- Human-readable tool titles and prompt/resource completion.
- Runtime v7 profile list-change notifications.
- `mcp-server.toml` registry manifest and expanded architecture documentation.
- MCP 2026-07-28 stateless serving over stdio and Streamable HTTP, with legacy 2025 fallback.
- Per-request protocol/client/capability envelopes, `server/discover`, server identity, private cache hints, and `subscriptions/listen`.
- In-band multi-round-trip Roots and exact-scope form elicitation protected by signed, expiring request state.
- `io.modelcontextprotocol/tasks` for selected long-running read-only tools, including get/update/cancel, TTL, cancellation, routing-header validation, and authenticated caller isolation.
- Standard behavior annotations on all 64 tools and audience/priority annotations on resources.
- Loopback-only HTTP runner plus a fetch-shaped handler for authenticated embedding.

### Changed

- Migrated from the monolithic SDK 1.30.0 package to exact `@modelcontextprotocol/{server,client,core,node}` 2.0.0 packages.
- Minimum Node.js version is now 20.
- Legacy logging, roots, and reverse elicitation remain available but are deprecated by MCP 2026-07-28.
- The root tarball ships all six native targets and is submitted through npm staged publishing for explicit maintainer/2FA approval. Split-package manifests remain version-locked for a future bootstrap, but v7.1 does not declare package names that npm cannot stage before their first publication.

### Removed

- The unreleased v8 preview facade, contracts, migration commands, remote sidecar, supervisor package, examples, conformance artifacts, and release gates. Its incompatible Tasks adapter was replaced by the standard extension on v7.1.

### Security

- Roots-capable clients fail closed while roots refresh or when `roots/list` fails.
- Filesystem resources repeat containment checks and bound file and directory reads.
- MCP logs exclude arguments, results, secrets, scripts, clipboard values, and image data.

### Verification

- All 208 automated tests pass locally, including legacy MCP, stateless MCP 2026-07-28, Tasks, MRTR, subscriptions, annotations, targeting, cancellation, filesystem containment, and package installation.
- The packed universal npm artifact installs cleanly and all seven public entry points import successfully.
- A live macOS arm64 test loaded the native module, enumerated the desktop, observed Accessibility state, captured a screenshot, injected a no-op pointer event, opened TextEdit, clicked, typed, round-tripped and restored the clipboard, and saved/read files.
- Direct native typing preserves Unicode punctuation, accented text, and emoji. TextEdit AppleScript callers remain responsible for choosing a Unicode-safe file encoding when saving plain text.

## v7.0.0 (2026-07-10)

Architecture-finish release. Builds on the v6.2.1 modernization with cancellation, progress, filesystem containment, a native binary resolver, and a session-layer split. See `docs/specs/MODERNIZATION-v6.2-v7.md`.

### Fixed (Windows)
- **Tool input schemas are now valid JSON Schema draft 2020-12.** Coordinate/region/size parameters were emitted as Zod tuples (`"items": [ … ]`), which draft 2020-12 rejects (it requires `prefixItems`). Some MCP hosts (e.g. Anthropic-backed clients) refused the whole tool list with a 400. These parameters now use length-constrained arrays (`{ type: "array", items: {…}, minItems/maxItems }`), valid across drafts, with identical runtime values. Affects `agent_pointer`, `zoom`, all click/mouse tools, `left_click_drag`, `resize_window`, `snapshot`, `multi_select`, `multi_edit`.
- **`type` no longer drops or garbles characters on Windows.** Native keyboard injection sent one `SendInput` per character, which the Windows 11 (UWP) text stack intermittently dropped/reordered. Characters are now sent as a single batched `SendInput` of `KEYEVENTF_UNICODE` events (atomic, reliably queued).
- **Multi-line typing preserves line breaks.** `write_clipboard` now normalizes `\n` → `\r\n` for `CF_UNICODETEXT`, and the session `type` handler routes newline-containing (or long) text through the clipboard-paste path, which is reliable on UWP controls.

### Docs / examples (Windows)
- Windows examples updated for the v7 wire shapes: `list_windows` → `{ windows: [...] }` and `get_frontmost_app` → `{ app: {...} }`.
- Notepad examples hardened for Windows 11's single-instance/tabbed/session-restoring Notepad: work in a fresh tab (`Ctrl+N`), drive the Save As dialog via accessibility (`set_value` on "File name:" + press "Save"), and close only that tab (`Ctrl+W`) instead of `Alt+F4`. De-hardcoded a `Desktop` path.

### Breaking
- **`[focusRequired: X]` description suffix is now OFF by default.** `focusRequired` remains available via `_meta` (`computer-use/focusRequired`) and `get_tool_metadata`. Restore the suffix with `COMPUTER_USE_LEGACY_FOCUS_TAG=true` (or `ServerOptions.legacyFocusTag: true`).

### Added
- **Cancellation** — tool handlers honor the MCP host `AbortSignal`: `wait` returns early, `run_script` `SIGKILL`s the child.
- **Progress** — `filesystem search` (and the bounded spawner path) emit `notifications/progress` **only when the request carries a progressToken** (no token → no spam).
- **Filesystem jail** — `COMPUTER_USE_FS_ROOTS` confines the `filesystem` tool to allowlisted roots (blocks `..`/symlink escapes). Unset = legacy unrestricted.
- **Native binary dual resolver** — `COMPUTER_USE_NATIVE_PATH` → optional platform package → legacy root binary → generic, with a doctor-friendly error. Lazy resolution.
- **Native `optionalDependencies` packaging** — per-platform packages under `packages/*` (lockstep version); the resolver prefers them, falling back to the legacy root binary shipped in the main tarball through the 7.x line.

### Architecture
- Session split continues into `src/session/*` (`tool-guide`, `fs-jail`, …); `session.ts` re-exports.
- rmcp evaluated — **NO-GO** for a rewrite (`docs/specs/SPIKE-rmcp.md`).

### Tests
- Suite expanded to cover cancellation, progress, FS jail, resolver, profiles/resources/elicitation, and the focus-tag deprecation modes.

## v6.2.1 (2026-07-10)

Release-completion gate for the v6.2 modernization (see `docs/specs/MODERNIZATION-v6.2-v7.md`, PR-19).

### Fixed
- **`COMPUTER_USE_STRUCTURED_CONTENT=false` now omits both `outputSchema` and `structuredContent`.** Previously only the `outputSchema` advertisement was suppressed while results still carried `structuredContent`, so the documented legacy text-only mode did not actually take effect. The flag is now evaluated per `createComputerUseServer` (also overridable via `ServerOptions.structuredContent`) and threaded through every result-mapping path, including the server-local `get_tool_metadata` handler.

### Changed
- **Pinned `@modelcontextprotocol/sdk` to exact `1.29.0`** (no caret range) for reproducible release builds (K11).

### Docs
- Corrected stale tool counts in README (feature matrix and architecture diagram) to **64**.
- Reconciled contradictory SDK "pin" wording in the CHANGELOG and modernization spec.

### CI / release assurance
- CI now runs the **full Node test suite on both macOS and Windows** (previously only `stdio.test.mjs` on macOS).
- Added a **package-content assertion** that the published tarball includes `dist/**`, `AGENTS.md`, `README`, `LICENSE`, and `skills/**/SKILL.md`.
- The stdio initialize/list/version smoke runs as part of the full suite on both platforms.

### Tests
- Added positive/negative coverage for the structured-content opt-out (enabled, disabled via option, disabled via env var), asserting both the result field and the `outputSchema` advertisement.

### Cancellation (PR-14)
- Tool handlers now honor the MCP host `AbortSignal` (`extra.signal`), threaded through `Session.dispatch`.
- `wait` returns early on abort instead of blocking the full duration.
- `run_script` (and the bounded spawner) `SIGKILL`s the child process on abort.
- Best-effort: many stdio hosts never send cancellation; unaborted behavior is unchanged. Covered by `test/cancellation.test.mjs`.

### Native loader (PR-15, resolver)
- `src/native.ts` now resolves the native binary via an ordered dual resolver: `COMPUTER_USE_NATIVE_PATH` → optional platform package `@zavora-ai/computer-use-mcp-${platform}-${arch}` → legacy package-root `computer-use-napi.${platform}-${arch}.node` → generic `computer-use-napi.node`, with a doctor-friendly error listing every attempt. Resolution is lazy (first `loadNative`).
- Additive/back-compatible: with the optional packages unpublished, resolution falls through to the legacy root binary (unchanged behavior). Publishing the platform packages + declaring `optionalDependencies` remains a follow-up. Covered by `test/native-resolver.test.mjs`.

### v6.2 MCP protocol modernization (ships in this 6.2.1 release)

Annotations, structured content, profiles, prompts, resources, skills, and approval elicitation. See `docs/specs/MODERNIZATION-v6.2-v7.md`.

### Protocol
- **Pin** `@modelcontextprotocol/sdk` to exact `1.29.0` (K11: exact tested version, no caret); migrate tool registration to `registerTool`
- **Tool annotations:** `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint` on all 64 tools (Appendix A)
- **`_meta`:** `computer-use/focusRequired`, mutates, and related fields for hosts that understand them
- **Server instructions** injected at initialize (tool priority hierarchy)
- **`structuredContent`** dual-write for priority tools (`doctor`, `policy_status`, guide, windows, etc.)
- **`outputSchema`** only where structured success paths are complete (K17)
- **MCP prompts:** `diagnose-desktop`, `fill-form`, `script-first`, `safe-desktop-task`
- **MCP resources:** `computer://display/main`, `windows`, `frontmost`, `policy`, `profile/tools`, `screenshot/latest` (**cache-only**, never captures on read)

### Wire format (breaking for text-JSON parsers)
- `list_windows` text JSON is now `{ "windows": [...] }` (was a top-level array)
- `get_frontmost_app` text JSON is now `{ "app": ... | null }`
- `get_active_space` text JSON is now `{ "active_space_id": number | null }`
- Object-shaped tools keep previous keys; additive fields only (`profile` on `policy_status`, guide confidence fields)

### Agent guidance
- **Skills** shipped under `skills/**` and included in the npm package
- **AGENTS.md** packaged; points at skills and prompts
- `get_tool_guide` returns additive `confidence`, `fallbackSequence`, `platform`, and profile remediation

### Profiles (init-time only)
- `COMPUTER_USE_PROFILE=core|ax|scripting|windows-admin|full` (default **`full`**)
- Filters tools at process start; no runtime `list_changed` in this release

### Policy / safety
- **PR-0:** `resize_window` added to mutating lock set (was missing from `MUTATING_TOOLS`)
- Tool catalog SSOT for mutates + annotations (`src/tool-catalog.ts`)
- Elicitation-based approval when the host supports it; **`approval_token` still wins** when valid
- `SECURITY.md` updated for Windows + 6.x and filesystem residual risk

### Client
- `listTools` returns annotations / `_meta` / schemas
- `listResources` / `readResource` / `listPrompts` / `getPrompt` helpers
- `ToolResult.structuredContent` passthrough

### Env
- `COMPUTER_USE_PROFILE` — tool profile (default `full`)
- `COMPUTER_USE_STRUCTURED_CONTENT=false` — disable structuredContent + outputSchema advertisement

## v6.2.0 (2026-05-16)

v6.1.1 adds **native Linux support** (X11 + Wayland), making computer-use-mcp a true cross-platform desktop automation server for macOS, Windows, and Linux.

### Linux native modules (Rust)
- **Mouse** — X11/XTest for X11 sessions, `ydotool` for Wayland. Absolute positioning, click, drag, scroll
- **Keyboard** — X11/XTest keycodes for X11, `ydotool` evdev keycodes for Wayland. Full key map with combos
- **Text input** — `xdotool type` (X11) or `ydotool type` (Wayland) for reliable Unicode text entry
- **Screenshot** — XDG Desktop Portal (GNOME Wayland), `gnome-screenshot`, `grim` (wlroots), `scrot` (X11 fallback)
- **Clipboard** — `wl-copy`/`wl-paste` on Wayland, `xclip`/`xsel` on X11
- **Window management** — GNOME Shell D-Bus Eval for Wayland, `wmctrl`/`xdotool` for X11
- **App management** — `/proc` filesystem + `wmctrl` + GNOME D-Bus for listing, activation, hide/unhide
- **Display** — X11 `XDisplayWidth`/`XDisplayHeight` for resolution and multi-screen
- **Workspaces** — `wmctrl -d` for listing, `wmctrl -t` for moving windows between desktops
- **Accessibility** — Stubs (AT-SPI2 integration planned for future release)
- **Scripting** — `bash` by default, `pwsh` if installed

### Wayland-native support
- Runtime detection via `XDG_SESSION_TYPE` environment variable
- Automatic fallback: Wayland tools → X11/XWayland tools
- Tested on GNOME 50 (Ubuntu 25.04) with Wayland session

### Platform detection
- `src/native.ts` — added `linux-x64` and `linux-arm64` targets
- `src/session.ts` — `IS_LINUX` constant, Linux-specific clipboard, scripting, and keyboard handling
- All Linux code gated behind `#[cfg(target_os = "linux")]` — zero impact on macOS/Windows

## v6.0.0 (2026-04-26)

v6.0 adds **native Windows support**, transforming computer-use-mcp from a macOS-only tool into a cross-platform desktop automation server. Every Windows API call goes through Rust via `windows-rs` with zero-overhead NAPI bindings — no Python, no pywin32, no subprocess overhead.

### Windows native modules (Rust)
- **Mouse** — `SendInput` with `MOUSEINPUT`, absolute coordinate normalization, move-and-settle pattern
- **Keyboard** — `SendInput` with `KEYBDINPUT` + `KEYEVENTF_UNICODE`, full VK code map with macOS modifier mapping (`command` → `Win`, `option` → `Alt`)
- **Screenshot** — DXGI Desktop Duplication (cached device/staging texture) with GDI BitBlt fallback. 20ms median, 1.5x faster than Python dxcam
- **Clipboard** — Native `OpenClipboard`/`SetClipboardData` with retry logic. 31x faster than pywin32
- **Window management** — `EnumWindows` + `GetWindowText` + `SetForegroundWindow` with `AttachThreadInput`. 80-1000x faster than comtypes
- **UI Automation** — `IUIAutomation` COM with tree walking, element search, Invoke/Value/Toggle patterns, control type → AX role mapping
- **Display** — `EnumDisplayMonitors` + `GetDpiForMonitor` for multi-monitor support
- **Virtual Desktops** — Registry-based enumeration from `VirtualDesktopIDs` binary blob, works on Server 2022 + Win10 + Win11. Create/destroy via keyboard shortcuts
- **Clipboard** — Native Win32 `OpenClipboard`/`SetClipboardData` with 3-retry logic

### New tools (58 total, up from 46)
- **`filesystem`** — Read, write, copy, move, delete, list, search, info. Node.js `fs` based, cross-platform
- **`process_kill`** — List and kill processes by name or PID. `taskkill` on Windows, `kill`/`pkill` on macOS
- **`registry`** — Windows Registry get/set/delete/list via PowerShell. Accepts `HKCU:\...` paths
- **`notification`** — Windows toast notifications via `ToastNotificationManager`
- **`multi_select`** — Batch click with optional Ctrl hold. Resolves labels via `find_element`
- **`multi_edit`** — Batch click+type for form filling. Resolves labels via `find_element`
- **`scrape`** — HTTP fetch + HTML-to-text extraction
- **`resize_window`** — Resize/move windows by name, ID, or foreground
- **`snapshot`** — Combined screenshot + UI tree + window list + desktop info in one call, with annotation overlay and grid reference lines
- **`zoom`** — View a specific screen region at full native resolution. Crops without downscaling — ideal for reading small text. Matches Claude's `computer_20251124` zoom action
- **`create_agent_space`** — Create virtual desktop (Ctrl+Win+D on Windows)
- **`destroy_space`** — Close current virtual desktop (Ctrl+Win+F4 on Windows)

### Screenshot enhancements
- **PNG format support** — `quality: 0` produces lossless PNG. 45% faster encoding than JPEG with pixel-perfect quality
- **Coordinate validation** — clicks/moves to coordinates outside display bounds return a clear error with valid range
- **Box-filter downscaling** — smoother resize with better quality than nearest-neighbor, also faster

### Session layer cross-platform
- Platform detection (`IS_WINDOWS`/`IS_MACOS`) at initialization
- Session lock path: `%TEMP%` on Windows, `/tmp` on macOS
- CFRunLoop pump skipped on Windows (no-op `drainRunloop`)
- Clipboard: native Win32 on Windows, `pbcopy`/`pbpaste` on macOS
- Long-text typing: clipboard + `Ctrl+V` on Windows, clipboard + `Cmd+V` on macOS
- PowerShell scripting bridge: `run_script` accepts `language: "powershell"` on Windows, Base64 UTF-16LE encoding
- `get_app_dictionary` and `list_menu_bar` return `platform_unsupported` on Windows
- `get_tool_guide` returns Windows-specific recommendations (PowerShell, process names, filesystem tool)
- `get_app_capabilities` reports `powershell: true` on Windows
- `type` tool gains `clear`, `press_enter`, `caret_position` parameters
- `prepare_display` minimizes windows on Windows (vs hiding apps on macOS)
- Identifier mapping: bundle IDs on macOS, process names on Windows — transparent to callers

### Performance vs Windows-MCP (Python reference)
| Operation | Rust NAPI | Windows-MCP | Speedup |
|---|---|---|---|
| Screenshot (800px) | 20ms | 32ms | 1.6x |
| Clipboard round-trip | 0.7ms | 21ms | 30x |
| Window listing | 1.7ms | 165ms | 97x |
| Frontmost app | 0.2ms | 169ms | 845x |
| Memory (RSS) | 118MB | ~180MB | 1.5x less |

### Breaking changes
- `run_script` language enum now includes `"powershell"` (additive, not breaking for existing macOS users)
- `package.json` `os` field changed from `["darwin"]` to `["darwin", "win32"]`

## v5.2.0 (2026-04-25)

v5.2 adds three reliability primitives — **cross-process session lock**, **main-runloop pump during sessions**, and **`prepare_display` focus strategy** — plus a new **`focusRequired` metadata** surface so agents can reason about which tools actually need the target frontmost.

Architectural choice: we follow Claude Code's foreground-only contract. Opt-in background AX automation was explored and rejected as unreliable in the general case (Freeform, SwiftUI popovers, Electron apps). Use `run_script` (AppleScript/JXA) when you need true background work.

### New tools
- **`get_tool_metadata(tool_name)`** — Structured per-tool metadata: `{ focusRequired: "scripting" | "ax" | "cgevent" | "none", mutates: boolean }`. Every tool also carries `[focusRequired: X]` as a suffix in its description so agents that read descriptions can filter without a separate call.

### New focus strategy
- **`focus_strategy: "prepare_display"`** — Before activating the target, hide every regular running app except the target and the terminal host (plus anything in `COMPUTER_USE_PREPARE_KEEP_VISIBLE`). Defends against focus-stealing background apps (screenshot watchers, notification banners) that race your activation. The response payload gains a trailing JSON block with `hiddenBundleIds` so callers can restore the layout later.

### Reliability
- **Cross-process session lock** — `/tmp/.computer-use-mcp.lock` held via `O_EXCL` for the duration of any mutating tool call. Prevents two MCP servers from fighting over the cursor. Stale-PID recovery: a lock held by a dead PID is reclaimed automatically. Observation tools skip the lock and stay concurrent.
- **Main-runloop pump during sessions** — While a mutating tool is in flight, a 1 ms `setInterval` drains the main CFRunLoop via a new `drainRunloop()` NAPI export. Matches Claude Code's `drainRunLoop.ts` pattern. Keeps NSWorkspace KVO updates and `@MainActor` async continuations making progress under libuv. Pump is refcounted and `.unref()`-ed so it doesn't keep Node alive on its own.
- **`return await` fix in `doClick`** — Latent bug since v4: the outer `try/finally` in dispatch was firing before the click helper's Promise resolved, which broke any code relying on session state set inside the helper. Fixed by changing `return doClick(...)` to `return await doClick(...)` in the five click case branches.

### Native module
- **`prepare_display(target_bundle_id, keep_visible)`** — Hides every regular non-target app except the keep list. Returns only the bundles we newly hid (already-hidden apps are excluded from the return), so restore is idempotent.
- **`drain_runloop` exposed as `drainRunloop()` NAPI** — Previously internal only.

### Session layer changes
- **`MUTATING_TOOLS`** — An explicit set of tool names that acquire the session lock + pump. Observation tools (`get_*`, `list_*`, `find_*`, `screenshot`) skip both.
- **`FocusStrategy`** union extended with `'prepare_display'`.
- **`ensureFocusV4`** return type extended to `{ hiddenBundleIds?: string[] }`. Dispatch decorates the response when set.
- **`resolveKeepVisibleBundles()`** — Env (`COMPUTER_USE_PREPARE_KEEP_VISIBLE`) > `__CFBundleIdentifier` > `TERM_PROGRAM_BUNDLE_ID` > fallback `com.apple.Terminal`.
- **Lock disabled by default when a mock native is injected** (`opts.native` present). Keeps property-based tests out of the filesystem without requiring every test to opt out.

### Tests
- 78/78 tests pass (up from 61 in v5.1). 17 new tests: 7 lock/pump, 5 prepare_display, 5 metadata.
- 12/12 smoke probes pass. Expected tool count bumped from 45 to 46.

### Tool count
- 45 → 46 (added `get_tool_metadata`).

---

## v5.1.0 (2026-04-25)

v5.1 fixes a latent bug that made `list_running_apps` / `activate_app` return stale data after the server had been running a while, and adds a new `list_menu_bar` tool that exposes every menu item's keyboard shortcut — letting agents skip menu traversal and press `cmd+X` directly.

### Bug fixes
- **NSWorkspace staleness** — `NSWorkspace.runningApplications` is KVO-observed; its contents only refresh when the main run loop pumps notifications. Long-lived Node hosts never spin the run loop, so the array was frozen at process-start state — apps launched afterward were invisible to `list_running_apps`, and `activate_app` returned `not_running` for them. Fix: drain pending sources via `CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.0, true)` before each read. Affects `list_running_apps`, `activate_app`, `get_frontmost_app`, and (transitively) `ensureFocusV4` / focus recovery.

### New tools
- **`list_menu_bar`** — Full menu bar for any app, with per-item keyboard shortcuts. Renders `AXMenuItemCmdChar` + `AXMenuItemCmdModifiers` as `"cmd+shift+n"` style strings. Call this BEFORE `select_menu_item` to see what exists — agents can then press the shortcut directly (one keystroke) instead of walking the menu bar.

### Enhancements
- **Complete shortcut extraction** — `get_menu_bar` (native) / `list_menu_bar` (MCP) now honour the modifier bitmask (Shift=1, Option=2, Control=4, "no Cmd"=8) instead of just the character. Previously only the raw key was returned, losing modifier information.

### Tests
- 61/61 tests pass. 12/12 smoke probes pass (tool count expanded to 45).

---

## v5.0.0 (2026-04-25)

v5 adds a **semantic accessibility layer** and a **scripting bridge** on top of the coordinate-based v4 surface. Agents now have three ordered approaches to automate macOS — scripting first, accessibility second, coordinates last — with two new discovery tools (`get_tool_guide`, `get_app_capabilities`) that help the agent pick correctly before it ever takes a screenshot.

### New tools (14)

**Accessibility (observation):**
- **`get_ui_tree`** — Accessibility tree for a window. Returns role/label/value/bounds/actions/children per node. Capped at 500 nodes.
- **`get_focused_element`** — Currently focused UI element (where typed text will go). Returns null if nothing is focused.
- **`find_element`** — Search a window by role, label, or value (AND of provided criteria). Faster than walking the full tree.

**Accessibility (mutation, strict-focus by default):**
- **`click_element`** — Click by role + label. Falls back to coordinate click if AXPress is unsupported.
- **`set_value`** — Set a UI element's value directly (e.g. text field content). Avoids the click → type dance.
- **`press_button`** — Shortcut for `click_element` with `role=AXButton`.
- **`select_menu_item`** — Walk AXMenuBar and select an item by path. Returns `availableMenus` on miss for recovery.
- **`fill_form`** — Set multiple values in one call. Partial failures are reported per field without aborting the batch.

**Scripting bridge:**
- **`run_script`** — Execute AppleScript or JXA via bounded `osascript`. Fastest path for scriptable apps (Mail, Safari, Finder, Numbers, Music, Messages, Notes, Calendar). Bounded by `timeout_ms`.
- **`get_app_dictionary`** — Inspect a scriptable app's dictionary (suites, commands, classes). Cached; invalidates on PID change.

**Discovery:**
- **`get_tool_guide`** — Recommend the best approach for a task description. Call BEFORE committing to screenshot-and-click.
- **`get_app_capabilities`** — Probe an app: scriptable? accessible? running? hidden?

**Spaces (read-only):**
- **`list_spaces`** — List user Spaces grouped by display. Pure read via CGS.
- **`get_active_space`** — Currently active Space ID.

### Session layer changes
- **Target resolution extended** — `window_id` is now first-class alongside `target_app`. Stale window IDs are cleaned from session state automatically.
- **Strict focus defaults** — `set_value` and `fill_form` join the keyboard tools in defaulting to `strict` focus (they write text, so wrong-target writes are more damaging than wrong-target clicks).
- **Similarity-ranked errors** — When an element is not found, `find_element` / `click_element` / `press_button` return the closest available labels (Levenshtein-ranked) in the error payload.
- **Scripting dictionary cache** — `get_app_dictionary` parses `sdef` XML once per PID; cached results survive across calls.
- **Tool guide table** — 12-entry regex table maps task phrases ("send email", "fill form", "rename file") to the preferred approach.

### Native module changes
- **`native/src/accessibility.rs`** (new) — AXUIElement FFI: tree walker, `find_element`, `perform_action`, `set_element_value`, `get_menu_bar`, `press_menu_item`. `ax_copy_value_as_string` uses `CFGetTypeID` to safely read CFString/CFNumber/CFBoolean values without crashing on type mismatch.
- **`native/src/spaces.rs`** (new) — dlsym-resolved CGS/SkyLight symbols for Space enumeration. Read surface (`list_spaces`, `get_active_space`) is reliable.

### Disabled / removed
- **Space mutation tools (`create_agent_space`, `move_window_to_space`, `remove_window_from_space`, `destroy_space`)** are not exposed via MCP. CGS-created Spaces are orphaned on SIP-enabled Macs (not visible in Mission Control) and window moves silently no-op without elevated entitlements. Gesture-based (Mission Control "+" click) and AX-based approaches both proved unreliable — dispatch and native code remain in the codebase for possible future revival but are not routed through the server.

### Client API updates
- New typed methods: `getUITree()`, `getFocusedElement()`, `findElement()`, `clickElement()`, `setValue()`, `pressButton()`, `selectMenuItem()`, `fillForm()`, `runScript()`, `getAppDictionary()`, `getToolGuide()`, `getAppCapabilities()`, `listSpaces()`, `getActiveSpace()`.
- All v5 mutating methods accept `SemanticOpts` (`targetWindowId`, `focusStrategy`).

### Breaking changes
- Version bumped to 5.0.0.
- Space mutation tools removed from the MCP tool surface (clients that called `create_agent_space` etc. will now get "tool not found").
- Screenshot auto-targeting now cleans up stale window IDs from `TargetState` when the window is no longer on-screen.

### Tests
- 61 tests (v5-session.test.mjs adds 22 property-based + example-based tests covering observation read-only guarantees, mutating-tool provenance, strict-focus defaults, similarity errors, timeout behavior, dictionary caching, and graceful Spaces degradation).

---

## v4.0.0 (2026-04-03)

### New tools
- **`get_window`** — Look up a window by its CGWindowID. Returns `windowId`, `bundleId`, `displayName`, `pid`, `title`, `bounds`, `isOnScreen`, `isFocused`, and `displayId`. Does not mutate session state.
- **`get_cursor_window`** — Get the window currently under the mouse cursor. Returns the same fields as `get_window`, or null values if the cursor is over the desktop. Does not mutate session state.
- **`activate_app`** — Activate an app and return structured before/after diagnostics: `requestedBundleId`, `frontmostBefore`, `frontmostAfter`, `activated`, `reason`, and optional `suggestedRecovery`. Replaces guesswork with actionable failure data.
- **`activate_window`** — Raise a specific window by CGWindowID using AXUIElement API. Handles hidden-app recovery automatically (unhide → activate app → raise window → poll). Returns `windowId`, `activated`, `frontmostAfter`, and `reason`.

### New parameters on all input tools
- **`target_window_id`** (optional number) — CGWindowID to target. Takes precedence over `target_app`. Available on all 13 input tools: `left_click`, `right_click`, `middle_click`, `double_click`, `triple_click`, `mouse_move`, `left_click_drag`, `left_mouse_down`, `left_mouse_up`, `scroll`, `type`, `key`, `hold_key`.
- **`focus_strategy`** (optional: `strict`, `best_effort`, `none`) — Controls focus acquisition behavior before input delivery. `strict` fails if the target cannot be confirmed frontmost (default for keyboard tools). `best_effort` attempts focus and proceeds regardless (default for pointer tools). `none` skips activation entirely.
- **`target_window_id`** on `screenshot` — Capture a specific window by CGWindowID. Takes precedence over `target_app`. Returns error (not fallback) if the window is not visible.

### Session layer changes
- **TargetState** replaces simple `targetApp: string` — now tracks `bundleId`, `windowId`, `establishedBy` (`'activation'` | `'pointer'` | `'keyboard'`), and `establishedAt` timestamp
- **Target resolution order**: `target_window_id` → `target_app` → current TargetState
- **Focus strategy dispatch**: per-call control over focus acquisition with `strict`/`best_effort`/`none`
- **Enhanced FocusFailure diagnostics** — structured JSON payload with `requestedWindowId`, `targetWindowVisible`, and `suggestedRecovery` (`"activate_window"`, `"unhide_app"`, or `"open_application"`)
- **Observation tools guarantee** — `screenshot`, `list_windows`, `get_window`, `get_frontmost_app`, and `get_cursor_window` never mutate TargetState

### Native module changes
- **CoreGraphics window enumeration** — `list_windows` now uses `CGWindowListCopyWindowInfo` directly from Rust via FFI, replacing the Swift subprocess (~200ms overhead eliminated)
- **`displayId` field** — all window records now include the `CGDirectDisplayID` of the display containing the window
- **AXUIElement window raise** — `activate_window` uses Accessibility API for window-level raise operations
- **Screenshot consolidation** — `window_id_for_bundle` in `screenshot.rs` replaced with native window enumeration; `take_screenshot` accepts optional `windowId` parameter directly

### Client API updates
- New typed methods: `getWindow()`, `getCursorWindow()`, `activateApp()`, `activateWindow()`
- All input methods (`click`, `doubleClick`, `rightClick`, `moveMouse`, `drag`, `type`, `key`, `scroll`) accept optional `{ targetWindowId, focusStrategy }` options
- `screenshot()` accepts optional `target_window_id` parameter
- Backward compatible — existing positional `targetApp` parameter preserved

### Bug fixes
- **Removed self-dependency** — `@zavora-ai/computer-use-mcp` no longer lists itself in `dependencies`

### Breaking changes
- Version bumped to 4.0.0
- `TargetState` replaces `targetApp` in session internals (no public API break — session is internal)
- Keyboard tools now default to `strict` focus strategy (previously best-effort). This may cause `FocusFailure` errors where v3 would silently send keystrokes to the wrong window. Use `focus_strategy: "best_effort"` to restore v3 behavior.

---

## v3.0.0 (2026-04-02)

### Features
- **Multi-provider screenshot sizing** — `provider` param on `screenshot` tool sets optimal width/quality per AI provider. Supported: `anthropic` (1024px), `openai` (1024px), `openai-low` (512px), `gemini` (768px), `llama` (1120px), `grok` (1024px), `mistral` (1024px), `qwen` (896px), `nova` (1024px), `deepseek-vl` (896px), `phi` (896px)
- **JPEG quality control** — `quality` param (1–100) on `screenshot` tool, passed through to `sips --setProperty formatOptions`. Default: 80
- **Non-vision model guard** — `COMPUTER_USE_VISION=false` env var (or `createComputerUseServer({ vision: false })`) makes `screenshot` return text metadata instead of image data, enabling text-only models (DeepSeek-V3, R1, etc.)
- **Server-wide provider default** — `COMPUTER_USE_PROVIDER` env var or `createComputerUseServer({ provider: 'gemini' })` sets the default for all screenshot calls
- **Screenshot deduplication** — consecutive identical screenshots return cached result without re-capturing
- **Animated drag** — ease-out-cubic at 60fps, distance-proportional duration (max 500ms). Fixes drag in canvas, scrollbar, and window-resize scenarios

### Reliability fixes
- **Move-and-settle before clicks** — all click operations now move the cursor first, wait 50ms for HID round-trip, then click. Fixes missed clicks on fast-rendering UIs
- **Clipboard-based typing** — text longer than 100 characters is typed via clipboard paste (save → write → verify → paste → restore) instead of CGEvent injection. Fixes long text in Electron apps, web inputs, and terminals

### Breaking changes
- `createComputerUseServer()` now accepts optional `ServerOptions` — backward compatible (no required params)
- Version bumped to 3.0.0

All notable changes to this project will be documented in this file.

## [2.0.4] - 2026-04-02

### Fixed
- `client.screenshot()` now accepts `width` and `target_app` parameters — previously they were silently dropped, causing full-screen captures even when a specific app window was requested.

## [2.0.3] - 2026-04-02

### Fixed
- Server entrypoint guard now matches the bin symlink path (`computer-use-mcp`), fixing MCP handshake timeout when running via global install.

## [2.0.2] - 2026-04-02

### Fixed
- Added `--prefer-offline` to npx invocation in README and mcp.json config to skip registry check on startup, preventing MCP handshake timeout on cached installs.

## [2.0.1] - 2026-04-02

### Added
- `screenshot` tool: `width` parameter — resizes output to specified pixel width using `sips`. Default: 1024px (reduces context size ~5× vs full resolution).
- `screenshot` tool: `target_app` parameter — captures only the target app's window using `screencapture -l <windowID>` instead of the full screen.
- TypeScript client `screenshot()` method updated to accept `{ width?, target_app? }`.

## [2.0.0] - 2026-04-01

### Added
- Initial public release with 24 tools: screenshot, mouse, keyboard, clipboard, app management, display info, and wait.
- Rust NAPI native module for in-process macOS API calls (no subprocess round-trips, no focus stealing).
- Full MCP server over stdio.
- Typed TypeScript client with in-process and stdio transport modes.
- Security hardening: two-layer input validation, no shell injection, temp file O_EXCL, bounded waits.
