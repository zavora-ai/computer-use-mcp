# Sculpting by hand through computer use: the skill, the server, and a Blender bridge

Status: a plan, 2026-11-22. The sphere test is done ([results](2026-11-22-sphere-test.md)): the method held, the
screen alone was enough to measure outline and depth, and the bridge moves after the skill. The head test followed ([results](2026-11-22-head-test.md)).

Built on 2026-11-23, uncommitted on `fix/blender-direct-input`, with tests and a live check in Blender: C1
(`mouse_strokes`), C2 (`expect.within`, `change` on `verify`), C3 (`measure_capture`), C4 (the 100 pixel rule and
brush-work guidance), C5 (`click_text {appeared}`), C6 (`ask_person` keep-alive) and C8 (`expect.measure` and
`stroke_loop`, experimental), the three stroke tools as an opt-in group (`COMPUTER_USE_STROKES=true`). In progress in
separate worktrees: C7 (pen pressure on Windows and Linux) and the read-only bridge. Not started: the
`blender-sculpt` skill's instructions (its scripts exist), C9 (the agent's own display). It follows the first full run of "HOW TO SCULPT STYLIZED FACE"
(maoly_studio, 35:14) through this server, and James's ask the same day: make manual sculpting efficient and accurate,
because strokes, pen pressure and a measured result are what other computer-use tools do not have. (The first wording here, "drawing with a brush is what other computer-use tools do not do", was wrong: agents paint in MS Paint, JS Paint and Clip Studio Paint through the mouse. What [the research review](2026-11-22-agent-sculpting-research.md) found nowhere else, as of 2026-11-23 and within what could be searched: pen pressure, a key pressed mid-drag, stroke shapes, and a measure of what changed, where and against a target.)

## Summary

The first run finished all 13 chapters in about 10 hours against the teacher's 35 minutes, and the face did not reach
her quality. Everything typed or picked from a menu worked on the first or second try; every brush stroke took three to
six. The cause is not the input: the strokes the server sends are the strokes Blender receives. The agent strokes blind.
It chooses screen points without knowing the surface under them or how far a brush moves it, it checks the result in a
screenshot that hides depth, and it sends about ten strokes per model turn where she makes hundreds in a few minutes.

The plan has three parts, in this order:

1. **The server** learns to send strokes in bulk and to measure what changed (how much, where, and against a
   reference image). These are general: a paint program or a CAD sketch needs them as much as Blender does.
2. **The skill** gets a sculptor's method: exact operations before freehand, a measured card for every brush, named
   strokes with rules, undershoot and correct, and big forms before small ones with a gate at each level.
3. **A Blender bridge** makes Blender legible to an agent: a workspace laid out for one, and a read-only add-on that
   tells the agent where things are. It locates and measures; the mouse and pen still do every stroke. This is the
   shape `browser_find` already has in this server: the page locates, the desktop tools act.

A one-day test on a sphere comes first and decides how much of part 3 is needed. The targets: four strokes in five land
on the first try, landmarks within 2% of the head's height of the drawing in front and side views, and the face from
scratch in the video's 35 minutes or less. None of the targets is measured yet.

## What the first run measured

From the run's logs (`face/steps.md`, `face/findings.md`, `face/waits.log`, 28 measured passes, 67 checkpoints) and the
tutorial session's own account:

| | The teacher | The first run |
|---|---|---|
| Time for the face | 35 min | about 10 h (chapters 1 to 5: 5.5 h; 6: 2.5 h; 7 to 13: 2 h 20 min) |
| Typed and menu operations | by hand and eye | first or second try, exact values |
| Brush strokes | one try, by feel | 3 to 6 tries each |
| Strokes per look | she watches while stroking | about 10 per call, one capture after |
| Reading depth | orbits | not from screenshots; vertex depths through a Python fixture |
| Check against the drawing | by eye through X-ray | measured: outline overlap 0.95 front, 0.89 side; profile within about 5 px |
| Surface quality | sees lumps and folds | missed them; an outline-matching run folded the mesh |
| Interruptions | none | 42 waits while the person used the same machine |

Four findings carry the plan:

- **A brush's effect was unknown until measured.** Grab moved about a third of the drag at strength 0.4. A radius under
  three voxels pulled spikes. Draw at the default strength barely dented an ear. A stroke pressed 3 px outside the
  outline moved nothing.
- **Scale decided whether a stroke landed.** At whole-head zoom a lip is about 10 px. After a box zoom the same strokes
  landed.
- **Matching the outline is not matching the form.** Run B reached the outline numbers and folded a 482-vertex sphere
  into flaps. The check has to see the surface, not only its edge.
- **The fixture did the seeing.** The run read vertex depths and the view's mapping through a file-based Python probe
  inside Blender (`tools/bl.mjs`, `q()`). A pure computer-use agent has no such thing today.

## Where we stand against the teacher

| Her action | Today | After this plan |
|---|---|---|
| References, primitives, transforms, modifiers, remesh | equal or better (typed, exact) | unchanged; the skill makes these the default route |
| Grab to the outline; push and pull depth | weak (3 to 6 tries, folds) | planned on the surface, sized from a brush card, checked for depth |
| Draw, Crease, Inflate details | slower (several tries, needs zoom) | named strokes at feature zoom, undershoot and correct |
| Smooth with a light pen | works on macOS only | pen pressure on Windows and Linux too |
| Pressure by feel within a stroke | fixed profile, no feedback | still no feedback within a stroke; short strokes and a measure between batches stand in for it |
| Watching the surface while stroking | cannot | still cannot; a local loop measures after every batch without a model turn |
| Judging depth | cannot from the screen | a depth view of the screen, or the bridge |
| Checking against the drawing | better (measured) | measured per landmark and per region |
| Speed | about 17 times slower | target: her pace or faster; unproven |
| Doing it again | she sculpts again | a recipe replays from landmarks; unproven on a whole face |

## Part 1: the server

Listed in the order to build. Sizes are S (hours), M (a day or two), L (several days).

| # | Change | Why | Done when | Size |
|---|---|---|---|---|
| C1 | **`mouse_strokes`**: up to 200 strokes in one call. Each stroke is a path or a generated shape (line, curve through points, hatch across a polygon, arc, spiral) resampled at a spacing, with `pressure` as a number, a list or a named profile (`taper`, `ramp`), plus `modifiers`, `hold_keys` and `button`. One focus, per-stroke times, stopped by Pause, Stop and take-over like a drag. | Today a stroke is one `mouse_drag` (64 waypoints) and `run_steps` holds 30 steps, so about 10 strokes per call. | 200 strokes replay in Blender with the same result as 200 `mouse_drag` calls; a stopped batch lets keys up and reports which strokes ran. | M |
| C2 | **Change that says where and how much.** `verify` and `expect: {changed}` return the changed area and its boxes; `expect` can require a change inside a region and none outside it. | "Changed" could not tell a stroke that landed from one that moved the wrong place. The capture helper already computes `diff {changed, area, dirty}` for live share. | A stroke on the nose passes `changed` in the nose region and fails when the change is on the cheek. | S |
| C3 | **`measure_capture`** (local, no model): `outline` returns a region's silhouette as points; `compare` takes a reference image and returns overlap and the offset at named points; `depth` reads a depth or normal view of the screen into numbers. | The agent needs errors in numbers, per landmark, without sending images to a model for every look. | The run's outline overlap (0.95, 0.89) is reproduced by the tool alone; a 5 px profile error is reported as 5 px. | M |
| C4 | **Target size in every capture, and the 100 px rule.** A capture with a region or target says how large it is on screen; the instructions and `get_tool_guide` say to work where the feature spans at least 100 px. | The run worked at the wrong scale until told to zoom in. | The guide for "sculpt the lips" names the zoom step first. | S |
| C5 | **`click_text {appeared: true}`**: search only what appeared since the last action, after it stops changing. | OCR clicks hit the viewport's own overlay text, and a check ran before the menu had drawn. | Shift+A then "Plane" clicks the menu item with a "Plane" object label on screen. | M |
| C6 | **`ask_person` keeps the request alive.** Progress notifications every 20 s while it waits (and `hand_off` with `wait_ms`); the description says a short client timeout needs raising. | Found live: an answer after 60 s was lost to the default client timeout. This is a bug in the 8.0 card work. | A default client and a 90 s answer: the answer arrives. | S |
| C7 | **Pen pressure on Windows and Linux.** Windows: synthetic pointer input as a pen. Linux: a tablet device through uinput, or libei where it offers one. | `pressure` is macOS only (`pressure_unsupported` elsewhere), and smoothing with a light pen is in every sculpt tutorial. | A pressure ramp in Blender on each platform draws a tapered stroke. | L |
| C8 | **Read-only steps in `run_steps`, and `expect: {probe}`.** A measuring tool (C3, the bridge's tools) can be a step or a step's check. | A batch should be able to stroke, measure and stop on the number, not on "something changed". | A batch stops when the profile error stops falling. | M |
| C9 | **The agent's own display** (spike). | 42 waits came from sharing one cursor with the person. On one Mac there is one cursor; this needs a VM or a second machine. | A written finding on what works; no promise. | spike |

C1 to C3 and C8 would be listed under an opt-in group, as live share is (`COMPUTER_USE_STROKES=true` or an embedding
host's option), so the default `desktop` list stays inside its byte budget (49,224 of 50,000 today).

## Part 2: the skill

A new `skills/blender-sculpt`, beside `blender-direct` (which stays the general route through Blender).

| # | Change | What it holds |
|---|---|---|
| S1 | **Keep the harness.** | The run's scripts are in a temporary folder that a reboot clears (`tools/bl.mjs`, `zoom.mjs`, `proj.mjs`, `surf.mjs`, `cprof.mjs`, `sculpt.mjs`, `strip.mjs`, `pen3.py` and many one-off files). Move the dozen that are tools into the skill's `scripts/`, cleaned of absolute paths. |
| S2 | **Exact before freehand.** | A table of which sculpting intents have a typed route: mask and a typed move for a big form, Mesh Filter for an even inflate or smooth, primitives and modifiers for eyes, lashes and brows, typed voxel sizes. Brushes are for what is left. |
| S3 | **Brush cards.** | The procedure for one test stroke on a scratch sphere and what to record: movement per pixel of drag, footprint, the effect of strength and pressure, per brush, radius in voxels and Blender version. Cards are kept in a file and reused. |
| S4 | **Named strokes.** | Pull (Grab from a view where the movement lies flat on screen), build (hatched Clay passes, alternating direction), cut (one Crease pass along a curve, pressure tapered at both ends), smooth (light Shift passes), inflate. Each with its rules: spacing as a fraction of the radius, radius of at least three voxels, a press a few pixels inside the outline. |
| S5 | **Undershoot, measure, correct.** | Aim each batch at 60% of the needed change, measure, close the gap; undo and adjust when the error grows; a checkpoint before each level (Blender keeps 32 undo steps). |
| S6 | **Levels and gates.** | Outline at low resolution with large Grabs; remesh; the planes of the face at feature zoom; remesh; eyelids, nostrils and the lip line at high zoom. A level is left only under an error threshold, and a fold check passes. |
| S7 | **The views that can be measured.** | Quad view for front, side and top in one capture; a flat silhouette; a normal-coloured matcap; a depth view if 5.3 offers one in the viewport (to verify in the test); and a side-by-side crop of the sculpt and the teacher's frame for the model to judge. |
| S8 | **Recipes.** | A nose, lips, an eyelid and an ear as stroke programs placed from landmarks, not pixels, so they carry to the next face. |
| S9 | **Following a video.** | Keys from the on-screen key overlay at full frame rate; pen strokes from the brush cursor (`pen3.py`); what her screen shows over what she says (0.018 on screen, "0.08" spoken). |

## Part 3: a Blender bridge for computer use

The question is how much of Blender the agent should be allowed to read directly. Three options:

| Option | What it is | For | Against |
|---|---|---|---|
| A. An agent workspace | A Blender app template: a fixed layout and window size, a header that is never cut off, a status line with the mode, object, brush, radius, strength, voxel size and vertex count in text large enough for OCR, quad view, 256 undo steps, its own settings folder. No code. | Pure screen: any computer-use agent can use it, and nothing is read behind the interface. | Depth and "what is under this pixel" still have to come from pixels. |
| **B. A plus a read-only add-on** | The add-on answers questions and changes nothing: the view's mapping (a point on the model to a point on screen and back), the surface point and normal under a pixel, depth along a view, named landmarks, which part of the mesh changed since the last question, a fold check. Three opt-in server tools use it (`blender_view`, `blender_locate`, `blender_measure`), as `browser_find` uses the page. | Strokes can be planned on the surface and checked in millimetres. The claim stays true: every stroke is a mouse or pen stroke. Read-only by construction, loopback only, off by default. | An add-on to install and keep working across Blender versions. |
| C. B plus strokes through the API | The add-on also runs `sculpt.brush_stroke`. | Fastest and most exact. | It is not computer use any more, and Blender's own MCP already covers API work. |

**Decided (James, 2026-11-22): B, the read-only add-on, is acceptable for the manual-sculpting claim.** In two steps. Ship the workspace (A) with the skill at once. Build the add-on from the fixture the
first run already used (a script inside Blender answering Python questions through two files); the work is to make it
read-only, give it fixed questions instead of arbitrary Python, and put the three tools in front of it behind
`COMPUTER_USE_BLENDER=true`. What it returns is data about the scene, never instructions, like every other read.

The screen-only route (S7 and C3) stays, for two reasons: it is what an agent has in an app with no bridge (ZBrush,
Nomad, a paint program), and it is the honest form of the claim "by looking at the screen". The sphere test says how
far it gets alone.

## Order of work

1. **Before anything: commit the status-card work and save the harness** (S1). The card work is uncommitted on
   `fix/blender-direct-input` and touches the files C1 to C6 will touch.
2. **The sphere test, one day.** By the screen alone: build cards for Grab, Clay Strips, Crease and Smooth, then sculpt
   a nose to a drawn profile. Measure first-try strokes, landmark error and time. Run it again with the fixture as the
   eye. The difference between the two runs sizes the bridge.
3. **Server, first slice:** C6 (the bug), C2, C1, C4. Then C3 and C8.
4. **Skill:** S2 to S7, written from the sphere test's numbers, then the workspace (option A).
5. **Bridge add-on and its three tools,** if the sphere test shows the screen alone is not enough for depth.
6. **The face from scratch, timed against the video** chapter by chapter: tries per stroke, landmark error, a fold
   check, front, three-quarter and side against her last frames. Then record it and replay it (S8, `export_steps`).
7. Later: C5, C7 (pen on Windows and Linux), C9 (own display).

## Targets

| Measure | First run | Target |
|---|---|---|
| Strokes that land on the first try | few: 3 to 6 tries each | 4 in 5 |
| Landmark error against the drawing, front and side | profile about 5 px after many tries | within 2% of the head's height |
| Folds and spikes at each level's gate | found by the person | none, found by the check |
| The face, live | about 10 h | 35 min or less |
| The face, replayed | not tried | 10 min or less |
| Waits for the person | 42 | 0 with its own display; unchanged without |

## What this plan does not promise

- **Her pace is unproven.** A model turn takes seconds; the plan removes most turns from the stroke loop, and the test
  will show what is left.
- **No feedback within a stroke.** A person adjusts pressure while the pen moves. Short strokes and a measure between
  batches are a substitute, not the same thing.
- **Taste.** The numbers say where the nose is, not whether the face is appealing. The person's notes on the status
  card changed the first run more than any measurement, and the plan keeps that loop.
- **The depth view** in Blender 5.3's viewport is from memory of earlier versions and is not verified.
- **"Others do not do this"** is not checked against primary sources. It needs the same competitor pass the v8 plan did
  before it goes in a release note.

## Open questions for James

1. **Which release?** The v8 plan calls 8.0 mostly built and gives 8.1 to background mode. Recommendation: C6, C2, C4
   and the skill's method in 8.0; `mouse_strokes`, `measure_capture` and the bridge as 8.0 experimental behind their
   flags if the sphere test passes, otherwise 8.1.
2. ~~Is a read-only add-on acceptable for the "manual sculpting" claim?~~ Yes (2026-11-22): it locates and measures,
   and every stroke stays a mouse or pen stroke.
3. **The showcase:** does the Blender trainer video use the bridge, the screen-only route, or show both?
4. **Whose machine?** A second Mac or a VM for the agent would remove the waits and let runs go unattended.
