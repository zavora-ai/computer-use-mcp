# What others have done with agents and sculpting, and what this server should add

Status: research, 2026-11-22, confirmed and written 2026-11-23. Nothing proposed here is built. It follows
[the sculpting plan](2026-11-22-blender-sculpting-plan.md), [the sphere test](2026-11-22-sphere-test.md) and
[the head test](2026-11-22-head-test.md), and James's ask: find how others have tried face sculpting with an agent or an
MCP server, whether anyone did it right and how precisely, then say how this server gets advanced capabilities.

How it was done: five research threads from primary sources (Blender MCP servers and scripted attempts, academic 3D
and sculpting agents, GUI agents in creative apps, other sculpting apps and precision baselines, closed-loop stroke
control), then a confirming pass that re-opened the sources for 11 precedents and 47 numbers. None of the 47 was wholly
wrong; 9 needed a corrected value, unit or attribution, and the corrected forms are used here. The full report and the
notes are in [the inputs folder](2026-11-22-agent-sculpting-research-inputs/). Where a claim was not re-opened in the
confirming pass it is marked "not re-checked".

The baseline is the working tree on `fix/blender-direct-input` on 2026-11-23, which already holds, uncommitted, three
opt-in tools from the plan: `mouse_strokes` (`src/registry/definitions.ts:271`), `measure_capture` (`:299`) and
`stroke_loop` (`:310`), plus a numeric check on a batch step (`:178`).

## Summary

- **Nobody has published an agent-sculpted head measured against a reference.** Three attempts come close, each on one
  axis only: ViSculpt by input route, Scenario's skill by subject, a Zenn write-up by tight numbers. None reports
  overlap, landmark or depth error for a head. Our head test's numbers are the only ones of their kind we found.
- **The plan's claim has to be narrowed.** "Drawing with a brush is what other computer-use tools do not do" is false:
  agents paint in MS Paint, JS Paint and Clip Studio Paint through the mouse, and one paper sculpts in Blender through
  simulated mouse input. What we found nowhere else: pen pressure, a key pressed mid-drag, stroke shapes, and a
  measured result that says where and how much.
- **Our precision is at "average head" level.** The head test's 1 cm on a 2 m head is 0.5% of its height. On the
  standard face benchmark an untouched average head scores 1.21 mm, about 0.5% of a life-size head, and the best
  method 0.76 mm. The likeness is in the last half millimetre, in the nose and lips, which is where we are weak.
- **The research explains our two failures.** Outlines can never show a hollow, however many views there are, so a
  matched outline with a wrong surface is the expected result. And published 3D agents that let a model judge renders
  do worse than those that measure, which supports the measured loop.
- **Twelve additions are proposed (R1 to R12).** The first four close the gap the head test named: targets and
  measures as depth and normal fields, a reference form captured through the same view, brush cards with a footprint,
  and a surface check that fails a hollow face without a person looking.

## Who has tried, and how far they got

| Who | Route | What it shaped | Precision reported | What is missing |
|---|---|---|---|---|
| [ViSculpt](https://arxiv.org/abs/2608.24169) (Peking University, arXiv, 25 Aug 2026) | Paper: PyAutoGUI mouse press, hold and release in Blender 4.5 Sculpt Mode on Windows 11. Released code: an add-on calling `bpy.ops.sculpt.brush_stroke` instead | Local edits to existing meshes (rabbit, fox, figure, pumpkin, armadillo). No head; the one head-related case is a listed failure | 48 raters, 20 tasks: 7.53 ± 2.13 of 10 against 7.20 ± 2.19 for human artists. No geometric error | Free paths (three scripted stroke types only), pressure, any measure against a reference |
| [Scenario's sculpting skill](https://github.com/scenario-labs/skills/blob/HEAD/skills/dcc/blender/scenario-blender-sculpting/SKILL.md) (26 Sep 2026, Blender 5.2) | Heads from scripted signed-distance clay and voxel remesh, finished with `brush_stroke` in a live session at constant pressure | Heads | Six test strokes moved 255 to 800 vertices each, 310 to 1,106 on a re-run. One mis-framed 30 px stroke flattened a 0.24 m head by 0.17 m | No result images, no comparison with a reference. Its own failure list: balloon jaws, gem-facet planes, a nose that floats in profile |
| [Zenn write-up](https://zenn.dev/yy7613/articles/c150ef962ccc1f) (29 Sep 2026, updated 8 Nov) | Claude Code on headless Blender 5.1, bmesh and numpy displacement fields with numeric gates. No Sculpt Mode | An anime-style game head, 2,518 quads, from an existing source mesh | A 0.05 mm symmetry gate, a 0.70 mm lid margin; unintended shifts of 1.3 to 12 mm caught by checks | A person circled every defect on a screenshot and judged the amounts. The gates are self-consistency, not likeness |
| Blender MCP servers | The official Blender Lab server ([26 tools](https://projects.blender.org/lab/blender_mcp/src/branch/main/readme_tools.rst), v1.0.3) and MCP for Blender run Python and return screenshots | Scenes, props, generated meshes imported | None for heads | No sculpt tool in either. [blenderwright](https://github.com/HoldMyBeer-gg/blenderwright/blob/HEAD/README.md) says so: "Sculpt strokes cannot be simulated" |
| Academic Blender agents (BlenderAlchemy, BlenderGym, VIGA, [BlenderWorld](https://arxiv.org/abs/2610.23986)) | Code and parameters, judged from renders by a model | Scenes, materials, blend shapes, procedural geometry | BlenderWorld: best model 79.9, every rubric item met on 42.2% of 223 tasks | No strokes. BlenderWorld lists operating Blender through its interface as future work |
| Head builders in research (not re-checked) | Sliders and parameters: game character creators, the HumGen3D add-on, MetaHuman's API | Heads | Similarity scores (CLIP, ArcFace), not geometric error | Limited to what the sliders span |
| ZBrush and others | Scenario's ZBrush skill replays recorded strokes through ZBrush's Python API; FormSculpt is its own app with a 3D-point stroke tool | No head result published | None | See *Other sculpting apps* below |
| 2D painting by general agents | Mouse strokes from the model: Claude Fable 5.2 in MS Paint ([XDA](https://www.xda-developers.com/someone-paid-45-for-claude-fable-52-to-make-an-ms-paint-image-and-the-results-arent-too-bad/), about 2.5 h, $45); GPT-6 Astra colouring line art in Clip Studio Paint ([Decrypt](https://decrypt.co/377514/openai-gpt-6-astra-review-shockingly-good)); Claude in JS Paint with scripting banned ([write-up](https://kriskrug.co/2026/09/27/claude-painted-my-portrait-ms-paint/)) | Pictures | None. No stroke counts for a whole work, no accuracy | Depth, pressure, any measurement |
| **This server** ([head test](2026-11-22-head-test.md)) | Real mouse strokes in Blender 5.3 Sculpt Mode, measured from captures | A blockout head with nose, lips, chin, eye sockets and eyeballs, 274 strokes | Outlines 97.6% and 97.7% overlap with the drawing; profile within 1.0 cm on average on a 2 m head; sockets within 4.5 mm on average | A nose and lips that read from the front; anything off the centre line; ears; pressure in the loop |

Three things stand out. Every route that produced a head avoided the brush for the form itself: Scenario builds it from
scripted clay, the Zenn author moves vertices, research uses sliders. The two that did use brushes report how many
vertices moved or how people rated it, not how close the result is to a target. And ViSculpt, the one that used the
mouse, does not let the model choose coordinates or the camera: asking the model for raw coordinates gave jagged,
misaligned strokes, and under free camera control the models lost track of the object, so it picks an anchor by
repeated four-way choices and a view from six fixed ones. That is the same lesson as ours from the other side: the
model decides what to change, and something that measures decides where the pointer goes.

## What "right" means, in numbers

| Baseline | Number | What it measures |
|---|---|---|
| [NoW benchmark](https://now.is.tue.mpg.de/nonmetricalevaluation.html), best method (TokenFace) | 0.76 mm median | Distance from each scan vertex to the reconstructed face, pooled over all test scans, after alignment with scale |
| NoW, MICA / DECA | 0.90 / 1.09 mm median | Same |
| NoW, the untouched FLAME 2020 template (an average head) | 1.21 mm median | Same |
| [REALY](https://arxiv.org/abs/2203.09729), nine single-image methods | 1.657 to 2.953 mm | Average over four regions (nose, mouth, forehead, cheek). Single regions run from 1.329 to 4.582 mm |
| Novices in ZBrush matching a reference head ([SketchMetaFace](https://arxiv.org/abs/2307.00804) study) | 10 to 18 minutes, rated 5.82 of 10 | Faithfulness judged by 50 raters |
| Four expert ZBrush artists ([3DCaricShop](https://arxiv.org/abs/2103.08204)) | About 40 minutes a head | 2,000 caricature heads |
| Sculptors' stroke counts ([SculptStat](https://arxiv.org/abs/1601.07765)) | 816 to 4,210 strokes a model | 13 models, about 25,000 strokes |
| Novices with and without stroke suggestions ([Autocomplete 3D Sculpting](https://arxiv.org/abs/1703.10405)) | 504 strokes in 23 minutes; 522 in 16 | 8 participants |
| Our head test, scaled to a 230 mm head (my arithmetic) | Profile about 1.2 mm on average; sockets about 0.5 mm | A 2D outline and a local depth, not the 3D distance above |

Read with care: these are not one scale. NoW pools 3D distances over a whole face; ours are an outline and one dent.
The comparison says only this much: being within 0.5% of the head's height on the profile is what an average head
achieves on a real face, and the best method beats the average head by 0.45 mm. So an outline number cannot tell a
likeness from a generic head. The regions that carry it (REALY's nose and mouth) are the ones our loop has not
measured from the front.

On effort, our 274 strokes are a third of the lightest sculpt in SculptStat. In one robot study a person shaping the
clay by hand got closer than the policy and used more actions to do it (16.7 grasps against 12 on a cone,
[SculptDiff](https://arxiv.org/abs/2403.10401)).

## Where the claim stands

| Capability | Who else has it | Here |
|---|---|---|
| A drag through several points in one action | [OpenAI's `drag`](https://github.com/openai/openai-python/blob/main/src/openai/types/responses/computer_action.py) takes a `path` and held `keys`; [kwin-mcp](https://github.com/isac322/kwin-mcp/blob/main/README.md) has waypoints with a dwell, any button, modifiers; Antigravity Desktop MCP has a multi-point path (not re-checked) | `mouse_drag`, 64 waypoints; `mouse_strokes`, 200 strokes of up to 400 points |
| Press, move, release as separate actions | [Anthropic](https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool) (`left_mouse_down`, `left_mouse_up`, `mouse_move`; `left_click_drag` is two points), [Gemini](https://ai.google.dev/gemini-api/docs/computer-use) (`mouse_down`, `mouse_up`, `move`) | Yes |
| Batches, with a check on a step | [cua-driver `run_steps`](https://github.com/trycua/cua/blob/main/docs/content/docs/cua-driver/reference/mcp-tools/batch-recording-and-settings.mdx): 1 to 64 steps, optional `expect` per step, stops at the first failure | `run_steps`, 30 steps, `expect` per step |
| A result that says whether the action took effect | cua-driver: `verified` and `effect` (`confirmed`, `unverifiable`, `suspected_noop`) | `effect`, `route`, `delivery`, `hint`, `next_call` |
| Sculpting in a 3D app through simulated mouse input | ViSculpt's paper (three scripted stroke types) | Free paths, any brush |
| Pen pressure or tilt | None found. The OpenAI, Anthropic and Gemini pages have no pressure, tilt or stylus term | Pressure on macOS; not Windows or Linux; no tilt |
| A key pressed at a chosen point of a drag | None found | `key_presses` |
| Stroke shapes drawn by the tool (curve, arc, hatch) | None found as a tool (Simular advertises spline movements in a Paint template; not re-checked) | `mouse_strokes`, working tree |
| A measure of what changed, where, and against a target | None found | `measure_capture`, `stroke_loop`, working tree |

A claim that holds on what we found: **this is the only agent tool we found that sends pen pressure, and the head test
is the only published head sculpted through real input strokes and measured against its reference.** It should carry
the date and the limit: video-only posts and most of Reddit, X and YouTube could not be searched.

Two things in that table are worth knowing. cua-driver's batch is larger than `run_steps` and checks steps too, and
the grounding problem that made pro apps hard is closing: the best 2025 model hit 18.9% of ScreenSpot-Pro's
targets (0.07% of the screen on average), and the [leaderboard](https://gui-agent.github.io/grounding-leaderboard/)
on 10 Nov 2026 lists a self-submitted 85.1%. Pointing is no longer the differentiator. Strokes, pressure and
measurement are.

## What the research says about our failures

| What went wrong in our tests | What the research says | Consequence |
|---|---|---|
| Outlines matched and the face was hollow (try 1, and the first run's "run B") | Silhouettes can only recover surface that shows in some silhouette ([Laurentini 1994](https://doi.org/10.1109/34.273735)); silhouette methods fail at concavities ([Kutulakos and Seitz 2000](https://www.cs.toronto.edu/~kyros/pubs/00.ijcv.carve.pdf)). With a front and a side outline alone, any horizontal slice can be a full rectangle (an inference, not from a source) | The outline is a gate for the blockout only. Form needs depth or normals per view |
| Good numbers, wrong-looking result | Two robot systems with near-equal Chamfer distance (0.0062 and 0.0066) were recognised by people 90% and 54% of the time ([RoboCook](https://arxiv.org/abs/2306.14447)) | One global distance is not enough. Measure per region, and keep a look |
| Nothing off the centre line had a target | The closest clay work uses a depth map and its spatial gradient as both target and measure ([Visual Sculpting](https://arxiv.org/abs/2605.17556), RA-L 2026). A mesh can be fitted in under 10 s from four orthographic normal maps and masks ([Unique3D](https://arxiv.org/abs/2405.20343)). Front and side drawings alone lose facial detail when turned into depth maps ([Lun et al. 2017](https://arxiv.org/abs/1707.06375), not re-checked) | Give every view a depth and normal target, taken from a reference form |
| Features one stroke wide; lips as straight bars | Painting and clay systems plan with a measured model of one stroke's footprint, placed by moving it: three parameters in [FRIDA](https://arxiv.org/abs/2210.00664), a push model at one pose in Visual Sculpting. About 100 samples is where more stop helping | A brush card should hold a footprint, not one gain, and the planner should cover the error with footprints |
| The mesh folded when chasing the outline | Raw per-vertex corrections turn a mesh inside out; spreading each step over a smooth neighbourhood fixes it ([Large Steps](https://rgl.epfl.ch/publications/Nicolet2021Large), abstract and code read) | A smoothness term beside the fit, and large soft strokes before small ones |
| A model looking at a render missed lumps | The best model verifier agrees with people 0.66 of the time where people agree 0.79 ([BlenderGym](https://arxiv.org/abs/2504.01786)); GPT-4o scores 64.52% on relative depth where people score 99.19% ([BLINK](https://arxiv.org/abs/2404.12390)); agents given geometric queries on the target reach their best Chamfer distance, 0.002 to 0.014 against 0.012 to 0.028 from one image ([3DHarnessBench](https://arxiv.org/abs/2609.06535)) | Numbers decide; the look is a gate, and it should be fed numbers and paired views |
| Ten strokes per model turn | With a fast runtime about 95% of an agent's task time is the agent's own, about 11.5 s per batch (derived from [cua-speedrun](https://arxiv.org/abs/2609.40284), Table 4) | The local loop is right. Published loops re-observe every 1 to 8 actions (not re-checked) |
| Humans still far ahead | Blender users given 8 minutes beat the best model system on all 13 metrics, 0.934 against 9.140 on blend shapes (BlenderGym). In a CAD interface a trained agent reaches 41.0% where an expert reaches 88.2%, and general agents finished nothing ([VideoCAD](https://arxiv.org/abs/2505.24838)) | A measured head at her pace would be a result nobody has |

## What to add

Sizes: S (hours), M (a day or two), L (several days). C and S numbers refer to the plan.

| # | Addition | Why (evidence) | Done when | Size |
|---|---|---|---|---|
| R1 | **Fields, not outlines.** `measure_capture` gains `normals` (decode a normal-coloured view on a grid) and returns the gradient of a depth grid; `compare` works on a depth or normal field against a saved field, with the error per named region | Visual Sculpting's target and measure; Unique3D's normal maps; the visual hull limit. `depth` today reads grey on a grid through a table (`src/session/measure-handlers.ts:72`) and `stroke_loop` compares it with typed `target_values` | Decoded normals on a unit sphere are within a stated number of degrees (to be measured: no published accuracy exists for reading a viewport). On the saved head, the error field marks the missing bow and corners of the lips, which the profile loop passed. The depth range shown is kept tight around the feature: a capture has 8 bits, so 0.5 m of range is about 2 mm a grey step (arithmetic) | M |
| R2 | **A reference form captured through the same view.** `measure_capture {save_as}` stores a depth or normal field under a name; a later call compares against it. The skill shows a reference mesh (a generated proxy, the teacher's file, a scan), captures front, side and three-quarter fields, hides it, and sculpts to them. The proxy is fitted to the drawings by outline first, and the drawings stay the authority on the outline | Nothing off the centre line had a target. A generated mesh as a first proxy is always misaligned with the drawings and must be fitted to them (Eurographics 2026 model-sheet paper, not opened in full) | Cheeks, nose wings and eye sockets each have a target and an error on the head test's head, with no number typed by hand | M |
| R3 | **Brush cards with a footprint.** One test stroke, measured by the depth view before and after, gives the brush's footprint (width, falloff, height per pass) at a size, strength and pressure. `stroke_loop` plans by covering the error field with footprints: greedy first, then refined | FRIDA and Visual Sculpting; the head test's "a stroke has to be as wide as the feature" becomes a result of the planner, not a rule. Our 19 card trials took 75 s, so 100 samples is about 7 minutes a brush | The eye sockets come out as they did, without the hand-made 11 by 10 plan; the lips come out curved | M to L |
| R4 | **A surface check that needs no person.** From the normal view: cells whose normals flip against their neighbours or face away (folds), and the roughness of the depth residual. `stroke_loop` stops and undoes when the error or the roughness rises, and can plan a Smooth pass | Large Steps; RoboCook. Try 1 of the head test had the best outline numbers and a hollow face. A long-running paint loop that scores only the region a batch touched rolled back 18 of its 36 checkpoints ([Claude learns to paint](https://claude-learns-to-paint.pages.dev/), not re-checked): undo is a normal move, not a failure | Try 1's checkpoint fails the gate; try 3's passes | M |
| R5 | **A better look at each gate.** The server writes one comparison image (sculpt and target side by side, same view and shading, with the normal view beside it) and the per-region error table as text. The model is asked which region is wrong and in which direction | Model verifiers are weak on small differences; numeric access helps; a depth map shown as a picture can hurt where the same depth as text helps (2026 preprint, numbers not extracted) | The look on try 2 (features one dab wide) names the nose and lips | S |
| R6 | **Stop a drag on a measurement.** `mouse_drag {until: {measure, below or above}}`: hold the button, move in small steps, read one small region after each, release when the number is reached | With Grab the surface follows the pointer, so this is visual servoing: it tolerates a crude model and the error falls steadily, though only near the goal (Chaumette 2007, not re-checked). It is the feedback inside a stroke that the plan said it could not promise | One Grab drag puts an outline point within 2 px of its target with no card for that brush | M to L |
| R7 | **A pen that behaves like a tablet, on every platform.** Windows through `InjectSyntheticPointerInput` as a pen (pressure 0 to 1024, tilt ±90, rotation, one pen, Windows 10 1809+). Linux through a uinput tablet now; libei's stylus interface later. macOS stays on tablet-subtype events. Add `tilt` and the eraser end. `mouse_strokes` takes the brush's diameter and spacing and resamples to suit | Nobody else sends pressure at all. On macOS a virtual HID pen reports no partial pressure on 26.2 ([Apple forum](https://developer.apple.com/forums/thread/845787), read through a summary), so that route is closed. Blender's Dots method lays a dab on every move event, so the event count changes the result; Space lays dabs by distance, and Spacing is a percentage of the diameter in the code ([`paint_stroke.cc`](https://github.com/blender/blender/blob/main/source/blender/editors/sculpt_paint/paint_stroke.cc)) though the manual says radius | A pressure ramp draws a tapered stroke in Blender and Krita on each platform; the same stroke at two event rates gives the same depth in Space mode | L |
| R8 | **The view's mapping from the screen, and a framing check.** `measure_capture {register}` fits scale and offset between the current outline (or two marked points) and a stored one, and returns pixels per unit and the origin, so targets and card gains follow a zoom. A card records the scale it was measured at, and `stroke_loop` refuses a batch when the view's scale is more than a tenth away from it | The head test took the mapping after a zoom from the fixture. A brush's size is in screen pixels, so a stroke means something else at every zoom: in Scenario's notes a 30 px stroke, made with the view left 18.4 m away, covered a 0.24 m head and flattened it by 0.17 m. Zoom is worth making routine: crop-and-refine lifted the 2025 grounding score from 18.9% to 48.1% ([ScreenSpot-Pro](https://arxiv.org/abs/2504.07981)) | After a box zoom the profile loop runs with no fixture call; a batch planned at one zoom is refused at another | M |
| R9 | **Strokes recorded relative to the form.** `export_steps` writes `mouse_strokes` in the outline's box (or between landmarks), and a replay maps them through R8 | ZBrush stores a stroke point by point with pressure and replays it rotated, scaled and offset ([`canvas_stroke`](https://developers.maxon.net/docs/zbrush/py/2026_1_0/api/zbr_cmds_modeling.html)). This is the mechanism for the plan's recipes (S8) | The nose recipe recorded on one head lands on a head 20% larger | M |
| R10 | **The same loop where there is no stroke API.** A ZBrush skill and a Nomad or Krita test using cards, fields and the loop unchanged | See *Other sculpting apps* | A measured bump in ZBrush like the sphere test's | M each |
| R11 | **A sculptor's stroke budget in the skill.** Levels with budgets (about 100 strokes for the blockout, 500 for the planes, 1,500 for features at zoom), small strokes, and 2 to 8 strokes between measures, more as the card gets exact | SculptStat, SculptDiff, the batch sizes in painting and clay work. At the sphere test's 43 strokes a minute, 2,000 strokes is about 45 minutes | The skill states budgets and the loop's defaults match | S |
| R12 | **A benchmark we publish.** A head from two drawings, from a sphere, by strokes only. Measures: outline overlap; depth error per region at life size from three views; folds; strokes, minutes, model turns, cost; and a rating by people beside the teacher's head | Nobody reports geometric error for an agent-sculpted head. ViSculpt's 48-rater protocol and the SketchMetaFace novice baseline give two published comparisons | `scripts/bench-sculpt-head.mjs` prints the table for the saved head; the mesh is read through the fixture for scoring only | M |

R1 to R4 are one piece of work: they are what the head test's own "Next" asks for (the nose and lips as depth fields,
measured by the depth view), with the research's answer to where the target comes from and how to keep the surface
sound. R5 and R11 are text and can go into the skill now.

## Other sculpting apps

This matters for the claim more than for Blender. In Blender an agent that wants a stroke without the mouse has
`bpy.ops.sculpt.brush_stroke`; Scenario and the released ViSculpt code use it. Elsewhere there is less:

- **ZBrush.** Python arrived in 2026.0 (10 Sep 2025). Maxon's
  [API overview](https://developers.maxon.net/docs/zbrush/py/2026_1_0/manuals/api_overview.html) says strokes "can only
  be recorded and played back" and "There is no way to create strokes programmatically", and that vertex positions,
  normals and UVs are inaccessible. A recorded stroke can be read point by point (position, pressure, key held) and
  replayed rotated, scaled and offset. A pixel of the canvas can be read for its normal; the depth component is marked
  broken in both SDK versions. Scenario's ZBrush skill, built on this, says in its own words "An agent has no pen" and
  "a scripted stroke has constant pressure".
- **Nomad Sculpt.** No scripting or plugins, by its developer's statements of 2021 and 2023; nothing later found.
- **3DCoat** has a Python and C++ API; **Mudbox** a C++ SDK; **Unreal 5.8** ships an experimental MCP server and
  MetaHuman has a Python face API (landmarks and model coefficients). None of these was re-checked, and no agent-made
  face was found in any.

So real pen strokes through the operating system are the only general way to sculpt with a brush in ZBrush and Nomad,
and this server already sends them on macOS. That is the reason to keep the strokes group free of anything Blender
specific, and to build the measures from the screen. Blender has a normal-coloured matcap; ZBrush's equivalent is from
memory and not checked.

## Changes to the plan

- **The claim.** Replace "drawing with a brush is what other computer-use tools do not do" with the narrowed claim
  above, dated. The plan's own note ("not checked against primary sources") can go.
- **Targets.** Add: every region of the face has a measured error, none above 2 mm at life size (1.7 cm on the 2 m
  head; REALY's single-image methods average 1.66 to 2.95 mm), and the surface gate (R4) passes with no person. Keep
  the outline target for the blockout only.
- **S7 (the views that can be measured).** Add the normal view and fields captured from a reference form (R1, R2).
- **S3 (brush cards).** A card holds a footprint (R3).
- **C7 (pen on Windows and Linux).** Moves up: pressure is the one input nobody else has, and Scenario names its
  absence as the limit of scripted strokes.
- **Part 3 (the bridge).** Unchanged. The research found nothing against a read-only add-on; it found that a target
  form matters more than the add-on does.

## Order of work

1. R5 and R11 into the skill (text).
2. R1, then R4: the normal view, fields and the surface gate, tested on the head test's saved tries.
3. R2: capture a reference form and sculpt the nose and lips to it. This is the head test's next step.
4. R3: footprint cards and the planner.
5. R12: the benchmark, run on the head as it stands and after each step above.
6. R8, then R9. R6 after the capture stream is persistent. R7 and R10 as their own pieces of work.

## What this does not show

- **A search is not proof of absence.** Reddit, X and YouTube mostly refused fetching, and video-only posts were not
  searchable. An agent-sculpted head could exist there.
- **ViSculpt** was read as text; its figures were not seen. Its paper and its code disagree on the input route, and
  the repository does not say why.
- **Scenario's results** are not public, so its heads could be better than its failure list suggests.
- **Units.** The Chamfer distances from RoboCook, SculptDiff and Visual Sculpting have no stated unit and are not
  millimetres. Visual Sculpting reports no final error for a finished sculpture.
- **Reading a viewport.** No published accuracy exists for decoding depth or normals from a screen capture. The sphere
  test's 1 to 2 mm on the Mist view is the only number we have, and R1's normal decoding is unmeasured.
- **Our numbers against the face benchmarks** are a comparison of scale, not of measure.
- **Not re-checked** in the confirming pass: Antigravity Desktop MCP, Simular's template, the batch sizes from painting
  and clay work, Chaumette on servoing, the head-by-sliders papers, the depth-as-text preprint, Lun et al., the
  Eurographics model-sheet paper, libei's stylus interface, 3DCoat, Mudbox and Unreal. A reported statement by a Blender developer about
  generative use could not be found in any primary source and is not used.
- **Venues** for several papers come from indexes, and five are preprints (PinchBot, SculptStat, 3DHarnessBench,
  BlenderWorld, cua-speedrun).

## Open questions for James

1. **Is a generated proxy mesh acceptable as a target?** R2 uses it only to measure against, as a sculptor uses a
   maquette; every stroke stays a mouse or pen stroke. The alternative is targets from the two drawings alone, which
   the research says lose the face's detail.
   **Answered 23 November 2026: "Yes, to measure only."** The proxy is shown, captured as fields and hidden. As read
   here, that rules out starting the sculpt from it and taking geometry from it (shrinkwrap, projection, a copied
   mesh): the form still comes from strokes alone.
2. **Publish the benchmark with 8.0?** It is the evidence for the narrowed claim, and nobody else has one.
3. **Pen on Windows before or after the face from scratch?** It is L, and it is the input nobody else has.

Files: the report is `2026-11-22-agent-sculpting-research-inputs/reports/Agent face sculpting prior art.md`; the seven
notes files, including the two confirming passes, are in
`2026-11-22-agent-sculpting-research-inputs/research_notes/Agent face sculpting prior art/`.
