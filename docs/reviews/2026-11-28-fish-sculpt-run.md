# The fish sculpt: what the server needs

On 28 November James asked for the fish sculpt from a course trailer (YouTube `0Ov7xYnP82E`, 5:51). The trailer shows
the finished fish but not the strokes, so he chose to match the result. The agent built it in Blender 5.3 with this
server's mouse, keyboard, pen and OCR tools:

- a subdivided box shaped to a reference sheet;
- Dyntopo and Grab for the outline;
- typed spheres for the fins and eyes;
- a voxel remesh, then Draw and Smooth;
- a scale texture stamped with Tiled mapping.

James then asked to "refine it and texture". That added a thicker tail stem, moved eyes and a taller dorsal fin, then
a UV unwrap and orange and peach texture paint. The result is close to the video's (`fish-sculpt-compare.png`,
`fish-painted-compare.png` in the inputs).

This note is about the server. It covers what the run had to work around, what went wrong, and what to build so the
next run takes fewer turns and does no damage it can't see. Times are local (UTC+3). Inputs are in
`2026-11-28-fish-sculpt-run-inputs/`.

## How it was run

- **One long-lived server.** A driver ran the server in-process (`createComputerUseServer({profile: 'full', strokes:
  true})`, `skills/blender-sculpt/scripts/lib.mjs:13`) and took commands from a folder (`helpers/driver.mjs`,
  `helpers/do.mjs`). The run kept one server and one status card across 310 shell calls. The checkout is not an MCP
  server in this host.
- **The fixture, not the bridge.** `skills/blender-sculpt/scripts/launch.sh:9` started Blender with `fixture.py`,
  which reads the scene back by running whatever Python it is given. It was used for checks only; every change to the
  scene went through the mouse and keyboard. The read-only bridge (`COMPUTER_USE_BLENDER`) was off.
- **Six helpers grew during the run** (`helpers/`):
  - menu walking by OCR;
  - typed transforms;
  - picking a brush and setting its size;
  - Front Faces Only;
  - paint colour, checked by reading it back;
  - mirroring strokes for the far side.

  Each one marks a gap, and most belong in the server or the skill.

## The numbers

From `tally.txt` (the driver's 845 result files) and the session transcript:

| | |
|---|---|
| Server calls | 845, running 427 steps and strokes inside batches |
| Machine time | 10.7 min |
| Waiting on the person | 53.6 min: 23.6 for "Refine it", and 30.0 for the end card, which timed out |
| Time working | about 71 min (06:53 to 07:45, then 08:08 to 08:27) |
| Shell calls, captures looked at, fixture read-backs | 310, 135, 78 |
| Refused or stopped by the server | 3 |
| Calls that succeeded but did the wrong thing or nothing | 22 (below) |

The machine worked for 11 of those 71 minutes; the other 60 went on turns. The needs below are ranked by the turns
they would have saved and by damage that went unseen.

## What went wrong

| Time | What happened | Turns, about | Cause | Need |
|---|---|---|---|---|
| 07:02 | `click_text "General"` clicked the brush shelf's General tab, not the New File menu item | 2 | The menu had closed between the read and the click; the cause was not found | 5 |
| 07:05 | `scroll down` zoomed in | 1 | Not established (see 9) | 9 |
| 07:07 | Return in the file browser confirmed the name field, not the save | 1 | Blender | skill |
| 07:11 | F3 search did not find Detail Flood Fill; found the Mesh Filter tool by hovering ten icons for tooltips | 2 | Blender; icon-only toolbar | 8 |
| 07:16 | Grab drags from the exact rim did nothing | 1 | The stroke started off the surface | 4 |
| 07:17 | A read of the mesh was stale | 1 | Dyntopo updates the mesh data only when Sculpt Mode is left (the bridge flags this; the fixture does not) | 2 |
| 07:22 | The menu walker missed "Mesh", read as "V Mesh" | 1 | OCR read the icon as a letter | 5 |
| 07:22 | `run_steps` refused a batch of typed transforms | 1 | The cap is 30 | 9 |
| 07:22 | Dorsal fin tilted the wrong way | 1 | Mine: the sign of the angle | — |
| 07:29 | Draw strokes to fill snout dents left bumps; undid 16 strokes | 2 | Technique | — |
| 07:35 | The Texture tab was found by its red checkerboard icon; the first Open click fell left of the button | 4 | Icon-only tabs; coordinates read off a capture | 2, 8 |
| 07:39 | Dents on the far flank, found 10 strokes later; Undo History read by OCR; smoothed out | 4 | Side-view Draw strokes reached through the thin body | 4 |
| 08:10 | After James answered the card, a numpad key and a brush pick went nowhere | 1 | **The card kept the keyboard** | 1 |
| 08:13 | Strokes meant for the right view ran in the left view and pulled spikes; undid 4 | 2 | A batch stopped with `user_active` at Numpad 3; my helper hid the error and the strokes ran anyway | 3 |
| 08:16 | The hex field got `A3A1C9`, not `C9521F` | 2 | Typing began before Blender's field was editing | 6 |
| 08:17 | Fins showed magenta in Texture Paint | 1 | Blender: an empty material slot left from the joined spheres | skill |
| 08:18 | The peach set in the header did not reach the brush | 2 | Blender: brush colour against the shared colour | 2, skill |
| 08:19 | A click meant for the Properties tabs opened the editor-type menu | 2 | Coordinates guessed for an icon column | 2, 8 |
| 08:21 | A hex stayed in the field and was not applied | 1 | Not committed | 6 |
| 08:22 | The colour picker stayed open | 1 | Blender closes a popup when it sees the pointer leave; a jump is one event | 7 |
| 08:25 | An orange stripe stayed down the middle of the face | 1 | Technique: side views never reach the centre line | skill |
| 08:56 | The end card timed out and closed with the server | — | Nothing stayed on screen for a person coming back | 9 |

## What the server needs

### 1. The card must give the keyboard back after a question (defect)

When a question has a text field, the card makes its panel key so the person can type
(`libexec/macos-status-card.swift:405-408`). On an answer it clears the first responder and sets `allowsKey = false`
(`:425-426`). It never resigns key, so the panel keeps the keyboard. Blender stays the frontmost app, so the server's
focus check passes and every key goes to the card. `src/session/ask-card.ts` does not reactivate the target after
the answer either.

- **Seen at 08:10.** James's "Refine it" answer had a notes field. The next `numpad3` and the brush picker did
  nothing, and `activate_app` on Blender fixed it.
- **How it was confirmed:** by reading the code and from the run. There is no isolated reproduction yet.
- **Fix:**
  1. In `answer(_:)`, give the keyboard back: resign key, and activate the app that was frontmost when the panel took
     key (recorded at `makeKey`).
  2. In the server, after an `ask_person` that showed a field, force activation of the target on the next input,
     even when it is already frontmost.
- **Test:** a question with a text field, then a `key` to a target window; the key must reach the target.

### 2. The bridge must answer what the run asked the fixture

The run read Blender back 78 times (`fixture-readbacks.txt`). The bridge answers 14 of those today: the active object,
mode, selection, vertex counts and surface hits. It cannot answer the other 64:

| Asked | Reads | Examples from the run |
|---|---|---|
| Sculpt tool state | 17 | brush name, type, size, strength, stroke method; texture and mapping; Front Faces Only; Dyntopo on and its detail; mesh symmetry |
| Paint, materials, UVs | 19 | shared and brush paint colour, and which one is used; material slots with face counts; images; UV range and zeroed UVs |
| Object details | 18 | rotation, scale, dimensions, modifiers, smooth shading, hidden state |
| UI layout | 10 | editor areas with their screen rectangles; which Properties tab is showing; the 3D view's perspective |

All of these are reads, so they fit the add-on's rules: no `exec`, no `eval`, no `bpy.ops`, no assignment to
Blender data. The proposal is one more tool, `blender_state {parts}`, returning:

- `context`: mode, active object, selection, workspace.
- `tool`: active tool, brush and its settings, Dyntopo, symmetry.
- `paint`: shared colour, brush colour, and which one is used.
- `objects`: rotation, scale, dimensions, modifiers, material slots with face counts, UV range.
- `ui`: each area's type and screen rectangle, the Properties tab, the 3D view's perspective.

`ui` also fixes the helpers' hard-coded layout. They assume the window is at (1100, 30), the brush picker at (1160,
127) and the paint swatch at (2330, 799), so they break when the window moves.

The skill scripts must move onto the bridge as well. `launch.sh:9` loads only `fixture.py`, and `lib.mjs:13` does not
pass `blender: true`. AGENTS.md says the bridge replaced the fixture that ran any Python, but the scripts were never
switched.

### 3. Strokes must know the view they were planned in

At 08:13 a batch stopped with `user_active` at its Numpad 3 step: input had come 4 ms before (who or what made it is
not established). My helper printed only the lines containing `"ok"`, so the stop went unseen. The next
`mouse_strokes` ran in the left view and pulled spikes on the wrong side of the fin.

The mirror helper had the same weakness. It computed the left view by hand (x → 3351 − x, then 3926 − x after a
zoom), and the strokes could not check that the view still matched.

Proposal:

- With the bridge on, `mouse_strokes`, `mouse_drag` and `stroke_loop` take `view`: what `blender_view` returned
  (direction, distance, pivot, region).
- When the 3D view differs, they refuse with `view_changed` before any motion. This is what `run_steps {frame}`
  already does for the window's size.
- Mirroring needs nothing new: `blender_locate {at}` takes screen points to the surface, and `blender_view {project}`
  takes surface points back to screen. The skill should use them in place of a formula.

### 4. Strokes must say what they did, front and back

All 47 `mouse_strokes` results returned `effect: unverified`, so every check was a capture the model looked at.

**Reach-through.** At 07:39 side-view Draw strokes reached through the thin body and dented the far flank. Nobody saw
it until ten strokes later, and it cost an Undo History read by OCR and smoothing passes. `blender_measure {changed}`
reports moved vertices as one count and one box (`libexec/blender-bridge/computer_use_bridge.py:609-628`). It does
not say which way they face.

Proposal:

- `changed` splits moved vertices into those facing the viewer and those facing away, by each vertex normal against
  the view direction.
- With the bridge on, a stroke batch on a Blender window returns that as its effect: `effect: changed` and `moved:
  {front, back, max_move}`. Any `back` count after side-view strokes is reach-through.

**A stroke that starts off the mesh.** At 07:16 Grab drags that started on the rim did nothing. `blender_locate {at}`
says whether a point hits the surface, so a batch could list the strokes whose first point misses (`missed_surface`)
instead of running them silently.

### 5. A menu walker for menus the app draws

`helpers/menu.mjs` opens a menu with a key at a point. Then, for each label, it finds the label by OCR among the lines
near the pointer, hovers it so a submenu opens, and clicks the last one. It was used for Add › Mesh › UV Sphere,
Apply › Visual Geometry to Mesh and others.

One call that both opens the menu and clicks would have prevented two misses:

- **The wrong "General" (07:02).** `click_text` reads, then clicks
  (`src/session/agent-desktop-handlers.ts:439-500`). By the time it read, the New File menu had closed, and the only
  "General" left was the shelf tab, which it clicked. The cause of the close was not found. Opening and clicking in
  one call leaves no gap. `click_text {appeared: true}` (8.0) does the same, but only inside `run_steps`.
- **"V Mesh" (07:22).** OCR read the menu's icon as a letter. Exact matching strips symbols at either end
  (`textCore`, `agent-desktop-handlers.ts:103`, used at `:150-152`) but not letters. Inside a menu walker one stray
  character before a label is safe to allow, because the only candidates are the menu's own lines.

Proposal: `click_menu {open: key or coordinate, at?, path: [...]}`, the OCR twin of `select_menu_item`, on macOS.

### 6. Typed text in a field the app draws must be checked

- **Lost characters (08:16).** `C9521F` went into the hex field as something else, because typing began before
  Blender's field was editing. In Blender, keys that miss an editing field are shortcuts, so lost characters can also
  run commands.
- **Not committed (08:21).** A hex stayed in the field and was never applied.

`helpers/paintcolor.mjs` fixed both by reading the colour back through the fixture and retrying.

Proposal: `type {check: true}`. After typing, it reads the text around the pointer by OCR and compares it with what
was typed. `run_steps` `expect: {text}` can already do this, but the run did not use it, and the skill should say to.
For colours and numbers in Blender, `blender_state` (2) reads the value itself.

### 7. Pointer motion for apps that watch it

At 08:22 Blender's colour picker stayed open after the pointer jumped away. It closed only when the pointer glided out
(`mouse_move {path, duration_ms: 600}`): Blender closes a popup when it sees the pointer leave, and a jump is a single
event. `COMPUTER_USE_POINTER_MOTION=glide` glides every call, which slows everything down.

Proposal: motion per target (`set_target {motion: "glide"}`), or glide by default for Blender. The server already
treats Blender specially for typing (`ONE_CHARACTER_PER_KEY_APPS`, `src/session/input-handlers.ts:65`).

### 8. Reading controls that are only icons

Blender's toolbar and the Properties tabs are icons:

- At 07:11 the run hovered ten toolbar icons, one call each, and read the tooltips by OCR.
- At 07:35 it found the Texture tab by its red checkerboard.
- At 08:19 a click meant for the tabs opened the editor-type menu.

Proposal: `read_tooltips {points, wait_ms}`. It hovers each point, waits for the tooltip and reads it, in one call,
clicking nothing. With the `ui` part of (2), the Properties tab column can be found from its area rectangle.

### 9. Smaller

- **The step cap.** `run_steps` takes at most 30 steps (`src/registry/definitions.ts:186`). Typed transforms took five
  steps each, and `helpers/xf.mjs` split its batches at 28 after one refusal. Keep the cap. The skill can type a
  transform as one `type` of keys (`sx0.09`, then Return), but that is not checked yet, so test it first.
- **A dev host for the checkout.** The driver existed only to keep one server and one card. `computer-use-mcp-http`
  (in `package.json` `bin`) already serves the checkout on loopback. A small client for it (`computer-use-mcp call
  <tool> '<json>'`) would replace `driver.mjs` and `do.mjs`.
- **The end card.** After 30 minutes with no answer the run ended, and the card closed with the server, so a person
  coming back sees nothing. Keep a finished card on screen until Close, or post a system notification.
- **Scroll direction.** `scroll down` zoomed Blender in. Natural scrolling is on (the default:
  `com.apple.swipescrolldirection` is not set). Whether Blender or the event's direction causes this is not
  established. `doctor` could report the setting. The run used Numpad + and − instead.
- **`user_active` could say which input it saw:** a key, a click or motion. That would help tell a person's nudge from
  anything else.

## Not the server: Blender notes for the skill

`skills/blender-direct` should gain these:

- **Saving.** In the file browser, Return confirms the field first; click Save Blender File.
- **Detail Flood Fill.** F3 does not find it: it lives in the Dyntopo popover.
- **Smoothing a faceted block.** Mesh Filter smoothing barely changes it, because it only eats at the facets' edges.
  Subdivide and apply first.
- **Magenta in Texture Paint.** Spheres joined in for fins keep an empty material slot. Assign their faces to the
  painted material.
- **Paint colour.** Paint brushes can use their own colour or the shared one. Set it in the Tool tab's Color Picker
  and read it back.
- **The face's centre line.** Side views never reach it; paint it from the front too.
- **Scale stamps.** A Draw texture needs Tiled mapping for an even sheet.
- **Thin bodies.** Turn on Front Faces Only for every brush before side-view strokes.
- **Grab.** Start the drag inside the outline, not on the rim.

## Mistakes that were mine

- **Hidden errors.** The helpers filtered tool output down to `ok` lines and hid the 08:13 stop. Scripts must stop on
  `ok: false`.
- **The dorsal fin's tilt.** I got the sign of the angle wrong.
- **Hard-coded coordinates.** The helpers assume where the window and its controls are. (2) gives them a source.

## Order of work

1. The card's keyboard (1): a small Swift change, plus reactivating the target in the server.
2. `blender_state`, and the skill scripts moved off the fixture onto the bridge (2).
3. Strokes that know their view and report front and back, and the surface check (3, 4). These need the bridge from
   step 2.
4. `click_menu` (5).
5. `type {check}`, glide per target, `read_tooltips` (6, 7, 8).
6. The rest (9) and the skill notes.
