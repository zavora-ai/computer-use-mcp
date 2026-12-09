# Verification of claimed precedents for an agent sculpting 3D heads or faces

Checked 2026-11-22 and 2026-11-23 against primary sources (arXiv full text, repository files read raw,
the original articles and posts). Verdicts: CONFIRMED, PARTLY, REFUTED, COULD NOT VERIFY.

Notes on method, for the report writer:

- Source wording is paraphrased here, with section names or line numbers so the exact text can be
  pulled. I reproduce source text verbatim only once (the blenderwright sentence). The three strings
  the brief asked me to confirm are repeated as the brief gave them, and I say whether the source
  matches word for word. Every number below was read on the primary page or file named beside it.
- X posts were read through the public mirror API `api.fxtwitter.com`, not on x.com itself.
- Raw copies of what I fetched are in
  `/private/tmp/claude-501/-Users-jameskaranja-Developer-projects-mcp-servers-computer-use-mcp/fe3aaf17-e8ca-437d-8c7e-1b821ca0445c/scratchpad/fetch`
  (a session scratch folder, so it may be cleared).
- Blocked pages: `www.blender.org` returned HTTP 403 to both fetch tools, so I used Internet Archive
  copies; Reddit refused automated fetches; x.com was read through the mirror above.

## Is there any documented case, as of today, of an agent sculpting a head in a sculpting application through OS-level mouse or pen strokes?

### Takeaway

No. Among the items verified, the only system that sends OS-level mouse strokes into a sculpting
application is the ViSculpt paper (PyAutoGUI into Blender's Sculpt Mode), and it makes local edits to
existing meshes, not a head, and its released code replaces the OS input with Blender's in-app stroke
operator. Every item that does produce a head does it with signed-distance fields, numpy or bmesh
displacement, or an in-app stroke API (`bpy.ops.sculpt.brush_stroke`, ZBrush `canvas_stroke`,
FormSculpt `sculpt_stroke`).

### Cited Findings

#### 1. ViSculpt: CONFIRMED that it exists and that the paper's "GUI" means OS-level mouse events; PARTLY, because the released code does not use OS input and nothing in it sculpts a head

Identity

- Title "ViSculpt: Visual-Centric Agentic Geometry Editing", arXiv:2608.24169v1, submitted 25 Aug
  2026, primary category cs.CV, cross-listed cs.GR and cs.HC. One version only. —
  [arXiv abstract](https://arxiv.org/abs/2608.24169)
- Authors Bo Pang and Jiaqi Pan (equal contribution), Xiaocheng Zhang, Jiacheng Xu, Guoping Wang
  (corresponding), Peng-Shuai Wang (project leader). All six list Peking University, China. —
  [arXiv HTML](https://arxiv.org/html/2608.24169v1)
- The two researchers who did not find it were probably searching for "sculpt" plus "GUI agent": the
  title says "geometry editing", and the arXiv API returns exactly one hit for "ViSculpt". —
  [arXiv API query](https://export.arxiv.org/api/query?search_query=all:ViSculpt)

What "through the GUI" means in the paper

- Section 3.2.2, "GUI Control": the Action Agent uses PyAutoGUI to set brush parameters, map the
  stroke trajectory from image space to viewport coordinates, and simulate mouse button press, hold
  and release. The paper adds that because Blender's own stroke processing receives the input, the
  strokes get Blender's built-in stabilisation and pressure simulation. That is OS-level synthetic
  mouse input, not an API call. — [arXiv HTML, Section 3.2.2](https://arxiv.org/html/2608.24169v1)
- The model does not draw free-form paths. Strokes are three scripted primitives: Smear (an
  outside-in fill built deterministically from a SAM mask; the model gives only the brush radius),
  Drag (an anchor point plus a displacement vector), Draw (paths from a handwriting font's medial
  axis, or contours of a generated reference image). The anchor comes from "QuadLoc", a recursive
  choose-one-of-four-coloured-quadrants query, because asking the model for coordinates was
  unreliable. — [arXiv HTML, Section 3.1](https://arxiv.org/html/2608.24169v1)
- View choice is one of six axis views picked by the model from renders; free camera control was
  avoided because the models lost track of the object. — [arXiv HTML, Section 3.2.2](https://arxiv.org/html/2608.24169v1)
- Setup: Windows 11, Blender 4.5 LTS; Gemini 3 Flash for all three agents (Planner, Action,
  Reflection), Gemini 3 Pro plus Grounded SAM2 for segmentation, Z-Image for Draw references. —
  [arXiv HTML, Section 4](https://arxiv.org/html/2608.24169v1)

What the released code does (this differs from the paper)

- Repository `sig-pku/ViSculpt`: one commit ("Initial commit", 2026-08-29), package version 1.0.0,
  13 stars when checked. — [GitHub repository](https://github.com/sig-pku/ViSculpt)
- Its `pyproject.toml` lists no PyAutoGUI or other OS-input library. Strokes go to a Blender add-on,
  "Geometry Editing RPC", a loopback JSON-RPC server (default port 8765) whose README lists
  executing sculpt strokes deterministically among its functions. —
  [pyproject.toml](https://github.com/sig-pku/ViSculpt/blob/HEAD/pyproject.toml);
  [add-on README](https://github.com/sig-pku/ViSculpt/blob/HEAD/dependencies/Geometry-Editing-Blender-Add-on/README.md)
- The add-on's `sculpt_brush_stroke` method calls `bpy.ops.sculpt.brush_stroke` with a list of stroke
  elements, or `bpy.ops.paintcurve.draw` in its PAINT_CURVE mode; execution modes are DIRECT_DABS,
  ANCHORED_DRAG and PAINT_CURVE. PAINT_CURVE refuses anything but pressure 1.0 and zero tilt. —
  [blender_api.py, lines 2782 to 2935](https://github.com/sig-pku/ViSculpt/blob/HEAD/dependencies/Geometry-Editing-Blender-Add-on/geometry_editing_rpc/blender_api.py);
  [sculpt_stroke.py, lines 202 to 318](https://github.com/sig-pku/ViSculpt/blob/HEAD/dependencies/Geometry-Editing-Blender-Add-on/geometry_editing_rpc/sculpt_stroke.py)
- The repository README asks for Blender 5.1 or 5.2 on Windows 10/11 or macOS 13+, and its default
  model is `gemini-3.7-flash`; the paper used Blender 4.5 LTS on Windows 11 and Gemini 3 Flash. —
  [repository README](https://github.com/sig-pku/ViSculpt/blob/HEAD/README.md)

What it sculpts

- Local edits to existing meshes from text: slimmer or drooped rabbit ears, a fox lowering a hand, a
  human figure's arms pulled inward and "SIGGRAPH" written on its chest, a smiley painted on a
  rabbit. The repository's demo prompts use a lucky cat, a pumpkin (carve a Halloween face), an
  armadillo and a fox. No head or face is sculpted from a primitive, and the task is described as
  preserving the input mesh's identity. —
  [arXiv HTML, Sections 1, 3.2, 4](https://arxiv.org/html/2608.24169v1);
  [repository README, Demo Examples](https://github.com/sig-pku/ViSculpt/blob/HEAD/README.md)
- The one head-related case is a listed failure: a vague prompt asking to make a David model better
  looking produced unpredictable deformation limited to basic Clay Strips strokes. —
  [arXiv HTML, Limitations](https://arxiv.org/html/2608.24169v1)

Evaluation and numbers (all from Section 4 and Table 1)

- 20 editing tasks; two results each (system, human artist in Blender) = 40 edited meshes.
- Blinded user study, 48 participants (39 non-experts, 9 experts, "expert" meaning prior graphics
  publications), ratings 0 to 10 for instruction adherence, visual quality and geometric plausibility.
- Mean ± SD, system vs human reference: all users 7.53 ± 2.13 vs 7.20 ± 2.19; experts 7.36 ± 2.17 vs
  7.12 ± 2.23; non-experts 7.57 ± 2.12 vs 7.22 ± 2.19.
- Auxiliary rating by vision-language models with the same questionnaire, five repeats each (N = 55
  runs): 6.51 ± 0.87 vs 6.54 ± 1.01.
- Time: about 2 minutes per edit, about 8 minutes with multi-step revisions; more than 85 % of
  runtime is model inference.
- The Reflection Agent's grader scores each sub-task 0 to 15 from before/after screenshots; the paper
  says this is a practical critic for retries, not an objective measure of geometric correctness.
- No geometric error, overlap, vertex-count, stroke-count or cost figure is reported. The comparison
  with the official Blender MCP server (Claude Sonnet 4.6 through Claude Desktop) is qualitative
  figures only. — [arXiv HTML, Sections 3.2.3, 4, 5](https://arxiv.org/html/2608.24169v1)

Stated failure modes

- Latency up to 8 minutes per edit; abstract instructions confuse the planner; self-occlusion and
  internal geometry defeat screenshot perception; primitives only do local surface deformation (no
  booleans, holes or merges); defects invisible in 2D renders (non-manifold edges,
  self-intersections) go unchecked. An ablation where the model outputs raw mouse coordinates gave
  jagged, misaligned strokes. — [arXiv HTML, Section 5 and Limitations](https://arxiv.org/html/2608.24169v1)

Code release

- The abstract promises code and a benchmark. Code is public (above). The repository holds four demo
  OBJ models; I saw no benchmark task set or artist reference meshes in its file tree. —
  [repository tree](https://github.com/sig-pku/ViSculpt)

#### 2. Scenario "sculpting" skill: PARTLY

Confirmed

- It exists: `skills/dcc/blender/scenario-blender-sculpting` in `scenario-labs/skills` (3,977 stars
  when checked), headed "Sculpting (heads and characters, Blender 5.2)", MIT. The folder's first
  commit is 9ac7861f, 2026-09-26T12:08:48Z, "feat(skills): add expert tools for DCC software and game
  engines (#159)". —
  [SKILL.md](https://github.com/scenario-labs/skills/blob/HEAD/skills/dcc/blender/scenario-blender-sculpting/SKILL.md);
  [commit history for the folder](https://github.com/scenario-labs/skills/commits/HEAD/skills/dcc/blender/scenario-blender-sculpting)
- Provenance: ported from `edemaistre/blender-expert-skills` v0.1, built 2026-09-24 (that repository
  was created the same day; 8 stars). —
  [Blender skills README, Provenance](https://github.com/scenario-labs/skills/blob/HEAD/skills/dcc/blender/README.md);
  [upstream repository](https://github.com/edemaistre/blender-expert-skills)
- Method as claimed: blockout and primary forms are built headless from a smooth-blended
  signed-distance "Clay" (ellipsoids, rounded boxes, half-space clips) meshed with OpenVDB or voxel
  remesh at a ladder of H/40, H/100 to H/110, H/130 to H/150 (H = head height, default 0.24 m), plus
  numpy "brushes" that edit vertices directly; surface finish is done with Blender's real brushes in
  a live GUI session. — [SKILL.md, Workflow and Numbers](https://github.com/scenario-labs/skills/blob/HEAD/skills/dcc/blender/scenario-blender-sculpting/SKILL.md)
- "Real brushes" means the in-app operator, not OS input: `bx_gui.stroke()` builds a list of stroke
  elements (location, mouse, pressure, size, time) and calls `bpy.ops.sculpt.brush_stroke(stroke=...)`
  inside `bpy.context.temp_override(window, area, region)`. Pressure is one constant per stroke
  (default 1.0). Headless, the operator's poll fails because there is no 3D view. —
  [bx_gui.py](https://github.com/scenario-labs/skills/blob/HEAD/skills/dcc/blender/scenario-blender-expert/scripts/bx_gui.py);
  [procedures.md, P12](https://github.com/scenario-labs/skills/blob/HEAD/skills/dcc/blender/scenario-blender-sculpting/references/procedures.md)
- How it frames before a stroke: `set_view(axis, frame=obj)` switches to Object Mode, selects only the
  object, turns Smooth View off, runs `view3d.view_axis` and `view3d.view_selected`, restores the
  mode and forces a redraw; the skill then tells the agent to check `region_3d.view_distance` is a
  few head heights. `stroke()` projects each world point to the region, ray-casts it onto the mesh
  and passes the hit in object space; brush `size` is a diameter in pixels, so it depends on zoom. —
  [bx_gui.py](https://github.com/scenario-labs/skills/blob/HEAD/skills/dcc/blender/scenario-blender-expert/scripts/bx_gui.py);
  [procedures.md, P13](https://github.com/scenario-labs/skills/blob/HEAD/skills/dcc/blender/scenario-blender-sculpting/references/procedures.md)
- The mis-framed stroke: confirmed. `view_selected` does not frame from Sculpt Mode, the view stayed
  at 18.4 m distance, and a 30 px Crease stroke covered the whole 0.24 m head and flattened it by
  0.17 m in depth, unseen from the front (found and fixed 2026-09-24). —
  [procedures.md, P13](https://github.com/scenario-labs/skills/blob/HEAD/skills/dcc/blender/scenario-blender-sculpting/references/procedures.md)
- Failure list: confirmed. The "Common mistakes" table has a balloon lower face (cheek, jaw and jowl
  as one sphere), a gem facet with a rim while the metric passes, and a nose that floats in profile
  (a feature attached at only two points). —
  [SKILL.md, Common mistakes](https://github.com/scenario-labs/skills/blob/HEAD/skills/dcc/blender/scenario-blender-sculpting/SKILL.md)
- How it checks results: numeric gates (`stage_report`: 1 component, 0 non-manifold, stretch
  p95/median under 2.5, mirror error under 1e-4; `lower_face_report`: flags "ball" when the lower
  face fits one sphere within 10 %; `profile_rhythm`; `planarity`) and renders at 85 to 95 mm from
  front, profile, three-quarter and below, plus silhouette and matcap sheets. The stated rule is that
  when a metric passes and the render looks wrong, the render wins. —
  [SKILL.md, Quality gates](https://github.com/scenario-labs/skills/blob/HEAD/skills/dcc/blender/scenario-blender-sculpting/SKILL.md);
  [critique.md](https://github.com/scenario-labs/skills/blob/HEAD/skills/dcc/blender/scenario-blender-sculpting/references/critique.md)

What differs from the claim

- The two strings "An agent has no pen" and "a scripted stroke has constant pressure" both appear
  word for word, but in the ZBrush skill (`scenario-zbrush-sculpting/SKILL.md`, lines 11 and 23), not
  the Blender one. The Blender files make the same point in terms of an agent without a tablet (the
  `bx_sculpt.py` docstring and the skill description). —
  [ZBrush sculpting SKILL.md](https://github.com/scenario-labs/skills/blob/HEAD/skills/dcc/zbrush/scenario-zbrush-sculpting/SKILL.md);
  [bx_sculpt.py](https://github.com/scenario-labs/skills/blob/HEAD/skills/dcc/blender/scenario-blender-sculpting/scripts/bx_sculpt.py)
- "255 to 1,106 vertices" merges two runs. The first GUI run reports 255 to 800 vertices moved per
  stroke; the 2026-09-24 re-run on the v2 head reports 310 to 1,106 vertices, largest move 0.021 H.
  Both ran six brushes (Clay Strips, Crease Polish, Draw Sharp, Flatten/Contrast, Smooth, Grab), all
  returning FINISHED, mirrored in X. These are six test strokes, not a finished head. —
  [procedures.md, P13](https://github.com/scenario-labs/skills/blob/HEAD/skills/dcc/blender/scenario-blender-sculpting/references/procedures.md)
- No result images or measurements against a reference are public. The repository tree has no image
  files for the DCC skills; the references point to `tests/code/blender-sculpting/...` (an example
  script said to run in 13 s, a comparison sheet), which the README says exist only on the build
  machine. The upstream repository's sculpting folder also holds only Markdown. —
  [Blender skills README, last paragraph](https://github.com/scenario-labs/skills/blob/HEAD/skills/dcc/blender/README.md);
  [repository tree](https://github.com/scenario-labs/skills)
- Evidence the README does give: blind-graded written scenarios (with skills won 7 of 7), execution
  tests rated level with or better than the unaided model on sculpting after a refactor, and a known
  limit that headless sculpting reaches concept quality. No reference comparison is described anywhere in the skill; the gates are
  internal form metrics and visual review. —
  [Blender skills README, Status](https://github.com/scenario-labs/skills/blob/HEAD/skills/dcc/blender/README.md)

ZBrush part

- Nine ZBrush skills exist in the same commit, ported from `edemaistre/zbrush-expert-skills` v0.1. —
  [ZBrush skills README](https://github.com/scenario-labs/skills/blob/HEAD/skills/dcc/zbrush/README.md)
- Strokes use ZBrush 2026's Python API (`zbrush.commands`), not OS input and not ZScript: a stroke
  string of canvas pixels in hex (`ZObjStrokeV02...`) is wrapped in `zbc.Stroke` and replayed with
  `zbc.canvas_stroke`, through a socket bridge plugin loaded into a running ZBrush. The proof given
  is one test where mesh volume went from 4.189 to 4.193. —
  [zb_stroke.py docstring](https://github.com/scenario-labs/skills/blob/HEAD/skills/dcc/zbrush/scenario-zbrush-expert/scripts/zb_stroke.py);
  [ZBrush expert SKILL.md, capability matrix](https://github.com/scenario-labs/skills/blob/HEAD/skills/dcc/zbrush/scenario-zbrush-expert/SKILL.md)
- The capability matrix says `canvas_click` drags do not sculpt, pen pressure in stroke strings is
  unknown, `press_key` does not work (ZScript `IKeyPress` or System Events from outside are named as
  unverified substitutes), and ZModeler clicks and Gizmo drags are to be handed to a human or a
  computer-use agent. — [ZBrush expert SKILL.md, capability matrix](https://github.com/scenario-labs/skills/blob/HEAD/skills/dcc/zbrush/scenario-zbrush-expert/SKILL.md)
- Status: the bridge was proven live for scripted strokes and exports, but full live tests of every
  skill were blocked by a ZBrush startup stall; the written-scenario blind grading went from 43 % to
  91 %. So there is no ZBrush head result at all. —
  [ZBrush skills README, Status](https://github.com/scenario-labs/skills/blob/HEAD/skills/dcc/zbrush/README.md)

#### 3. Zenn article: CONFIRMED, with one number misread (PARTLY on the "1.3 to 13.8 mm" claim)

- Article by Zenn user yy7613; the Japanese title translates as "A record of trying to make a
  game-character base body with AI and Blender". Published 2026-09-29T23:29 JST, body updated
  2026-11-08T22:16 JST (Zenn's article API). —
  [Zenn article](https://zenn.dev/yy7613/articles/c150ef962ccc1f);
  [Zenn API record](https://zenn.dev/api/articles/c150ef962ccc1f)
- Method confirmed: mainly Claude Code with Claude Opus 5.5 running Blender 5.1 headless
  (`--background --factory-startup`), editing the mesh with bmesh, BVHTree, KDTree and numpy; scipy
  and matplotlib outside Blender for least squares and graphs. The models tried over time were Fable
  5, Fable 5.1, GPT-6 Astra and Claude Opus 5.5. No brush strokes and no GUI: each change is a
  declared vertex displacement field, re-derived to check a zero difference, then frozen to an npz
  file. — [Zenn article, introduction, environment table, chapter 1](https://zenn.dev/yy7613/articles/c150ef962ccc1f)
- Size confirmed: the head is 2,568 vertices and 2,518 quads (face, skull, neck, ears, mouth
  interior). Head height H is 0.2302 m. — [Zenn article, "finished model" table and chapter 1](https://zenn.dev/yy7613/articles/c150ef962ccc1f)
- Gates confirmed (chapter 9 table, criterion then finished model): left/right difference 0.05 mm or
  less, listed as "pass" (the measured value is not given); eyelid coverage margin 0.3 mm or more,
  0.70 mm; eyeball penetration 0; neck seam gap under 0.5 mm, 1.7e-7 m; vertex jumps under 5 mm,
  none in the run animation; alternating-crease RMS 5° vertical and 8° horizontal, 4.1° and 2.0 to
  4.0°; upper-lid dent index 7 or less, 3.2 or less. Two gates still fail: a few non-convex quads at
  the eye corners, and some edge stretch. — [Zenn article, chapter 9](https://zenn.dev/yy7613/articles/c150ef962ccc1f)
- The "1.3 to 13.8 mm unintended shifts" claim mixes two things. Unintended shifts the article
  reports: six upper-lip vertices moved 1.3 to 4.1 mm when rim vertices were transferred as faces;
  the chin tip slid 3.7 mm under smoothing; a 6 mm step where a displacement was cut off at the back;
  skin moved 10 to 12 mm when all three components were evaluated instead of the normal component.
  13.8 mm is the maximum of an intended displacement (moving the cranium fore and aft). —
  [Zenn article, chapters 2, 3, 4, 6](https://zenn.dev/yy7613/articles/c150ef962ccc1f)
- Where the starting head came from: the article states as a precondition that a source head mesh
  (a "draft") already exists, and chapter 3 transfers shape, shape keys and weights from the original
  polygons by nearest point and barycentric coordinates onto a redesigned topology. Earlier attempts
  shown are a 2026-07 blockout built from drawings and landmark points and a 2026-08 rebuild from
  TRELLIS.2 output; the author calls those results bad. The body is MPFB2 (MakeHuman) with the head
  swapped in. — [Zenn article, "Notes", "comparison with the early days", chapter 3](https://zenn.dev/yy7613/articles/c150ef962ccc1f)
- How much a human directed: closely. The author looked at clay renders, circled the bad spot in red
  on a screenshot, added a one-line hypothesis, named what to exclude, and approved large changes;
  the table in chapter 10 says the human judges amounts. The model chose where to cut sections,
  wrote the graphs and proposed thresholds and fixes. The author says results before GPT-6 Astra were
  primitive assemblies that could not reproduce a jaw. —
  [Zenn article, chapter 10 and closing remarks](https://zenn.dev/yy7613/articles/c150ef962ccc1f)
- Not in the article: time, cost, stroke counts, or any error measured against a reference likeness.
  The design values are described as chosen for this model's style. —
  [Zenn article, "Notes"](https://zenn.dev/yy7613/articles/c150ef962ccc1f)

#### 4a. blenderwright: CONFIRMED

- The brief's string "Sculpt strokes cannot be simulated" is the bold lead of a bullet at README line
  373, inside a collapsed "Known limitations" block under the "Limitations" heading. The bullet goes
  on to say brushes, symmetry, dyntopo and remeshing can be configured but, in the README's words,
  "actual brush strokes are not yet exposed". —
  [blenderwright README](https://github.com/HoldMyBeer-gg/blenderwright/blob/HEAD/README.md)
- Context: the README lists 279 tools in 32 modules; the Sculpting domain has 10 tools (brushes,
  remesh, multires, symmetry, dynamic topology, stroke method, masks, face sets). It targets Blender
  5.2 LTS, and raw Python is off until the person ticks a box. Repository had 204 stars, last push
  2026-11-20. — [blenderwright README](https://github.com/HoldMyBeer-gg/blenderwright/blob/HEAD/README.md)

#### 4b. Official Blender Lab MCP server: CONFIRMED no sculpting tool; version CONFIRMED; the developer statement COULD NOT VERIFY

- The generated tool listing has 26 tools and none mentions sculpting: two code-execution tools
  (`execute_blender_code`, and a background-process variant), ten blend-file summaries, object and
  scene summaries, three screenshot tools, four workspace/viewport jumps, two renders, and API and
  manual search. Sculpt operators are reachable only as Python through `execute_blender_code`. —
  [readme_tools.rst](https://projects.blender.org/lab/blender_mcp/src/branch/main/readme_tools.rst)
- Version and date: latest tag v1.0.3, 2026-09-11 ("Screenshot Fix"); v1.0.2 on 2026-09-08; v1.0.0
  "Initial release" on 2026-04-27; first tagged build v0.1.0 on 2026-03-24. On main the add-on
  manifest still reads 1.0.0 and the server's `pyproject.toml` 1.0.2. Requires Blender 5.1 or newer. —
  [releases](https://projects.blender.org/lab/blender_mcp/releases);
  [Blender Lab page, archived 2026-11-18](https://web.archive.org/web/20261118051838/https://www.blender.org/lab/mcp-server/)
- Stated scope: the README describes a lightweight server giving a natural-language interface to the
  Python API and documentation, deliberately small. The Lab page's worked examples are scene
  analysis, data-block renaming, debugging and documenting a node setup; its only sculpting item is
  an untested question about which brushes to use for tree branches. The page warns that
  model-written code runs in Blender with no guards. —
  [repository readme](https://projects.blender.org/lab/blender_mcp/src/branch/main/readme.md);
  [Blender Lab page, archived](https://web.archive.org/web/20261118051838/https://www.blender.org/lab/mcp-server/)
- The reported developer statement about avoiding generative use cases: not found. I searched the
  archived Lab page, the README, `prompts.yml`, all 75 issues and pull requests of `lab/blender_mcp`
  with their comments, and the design task and its six comments. None contains such a sentence. —
  [design task #152011](https://projects.blender.org/blender/blender/issues/152011)
- Closest verified statements: (a) the Blender Foundation chairman's news post of 2026-05-01 says
  Blender has no generative-AI functionality and none is planned for integration; (b) the design
  task frames the goal as applied research with mundane use cases, and Campbell Barton's comment of
  2026-01-06 lists simulating user input as a possible but dangerous later direction. Neither is
  about the MCP server "avoiding generative use cases". —
  [Blender news post, archived 2026-10-18](https://web.archive.org/web/20261018053942/https://www.blender.org/news/upcoming-blender-development-fund-and-ai-policies/);
  [design task #152011](https://projects.blender.org/blender/blender/issues/152011)
- A commercial competitor's comparison page says the official server is aimed at analysis and
  scripting, not art generation; that is the page author's inference, attached to the chairman's
  statement above. This may be where the reported "developer statement" came from. —
  [StraySpark comparison](https://www.strayspark.studio/blog/official-blender-mcp-server-comparison-2026)

#### 5a. XDA, Claude painting in MS Paint: CONFIRMED (secondary source; original post not reached)

- "Someone paid $45 for Claude Fable 5.2 to make an MS Paint image, and the results aren't bad",
  published 2026-11-14T00:39:52Z (the evening of 13 November in US time zones). —
  [XDA article](https://www.xda-developers.com/someone-paid-45-for-claude-fable-52-to-make-an-ms-paint-image-and-the-results-arent-too-bad/)
- Model: Claude Fable 5.2. Harness: the article says a r/ClaudeAI user gave the Claude application
  control of their mouse. The picture was original, described in a prompt, not a copy. Time about 2.5 hours;
  API calls about $45. —
  [XDA article](https://www.xda-developers.com/someone-paid-45-for-claude-fable-52-to-make-an-ms-paint-image-and-the-results-arent-too-bad/)
- Whether each stroke was a model-issued drag or a model-written script: not stated. Stroke or action
  counts: none. Quality: the writer's opinion only (not bad, pretty cool); no measurement. The
  article says the user was copying an earlier Reddit post in which GPT Astra painted in MS Paint. —
  [XDA article](https://www.xda-developers.com/someone-paid-45-for-claude-fable-52-to-make-an-ms-paint-image-and-the-results-arent-too-bad/)

#### 5b. Decrypt, a GPT model painting: CONFIRMED, with the model named and the Paint part thinner than claimed

- "OpenAI's GPT-6 Astra Is Shockingly Good at Almost Everything", Decrypt, 2026-09-06. The model is
  GPT-6 Astra. — [Decrypt article](https://decrypt.co/377514/openai-gpt-6-astra-review-shockingly-good)
- Clip Studio Paint: an illustrator (X handle taiyaki_sun) gave Astra their own hand-drawn line art
  and asked it to colour it in paint software with the mouse. Their post (2026-09-05 08:12 UTC, 3.16
  million views) says Astra did everything in the time-lapse, including making layers, zooming and
  picking pens, while they only watched, on the $100 Pro plan at maximum effort, with the usage meter
  going from 78 % to 57 % (Decrypt reports this as 21 % of quota). —
  [original post](https://x.com/taiyaki_sun/status/2096149368193839455);
  [Decrypt article](https://decrypt.co/377514/openai-gpt-6-astra-review-shockingly-good)
- MS Paint: one sentence only, saying other users shared videos of Astra reproducing their photos in
  Paint through computer use. No user, count or link is given for those. —
  [Decrypt article](https://decrypt.co/377514/openai-gpt-6-astra-review-shockingly-good)
- Not stated: session length, stroke or action counts, dollar cost, whether strokes were individual
  model actions or scripted batches, any quality judgement beyond the illustrator's enthusiasm. —
  [Decrypt article](https://decrypt.co/377514/openai-gpt-6-astra-review-shockingly-good)

#### 5c. Claude painting a portrait in JS Paint with scripting banned: CONFIRMED, with a caveat on what 834 counts

- "I Made Claude Paint My Portrait in MS Paint. No Scripts.", Kris Krüg's blog, published
  2026-09-27. — [blog post](https://kriskrug.co/2026/09/27/claude-painted-my-portrait-ms-paint/)
- Setup: the author gave Claude a profile photo and JSPaint (the browser clone of MS Paint) with one
  rule: brushes and clicking only, and no use of the harness's JavaScript tool. Four sessions. Before painting,
  Claude mixed a palette through the Edit Colors dialog by typing RGB values (a seven-step beard
  ramp, five skin tones, two background glows, a near black). Canvas about 600 px. —
  [blog post](https://kriskrug.co/2026/09/27/claude-painted-my-portrait-ms-paint/)
- 834: the time-lapse is JSPaint's own undo history exported as a GIF, 834 frames, each a real
  stroke. It is not the whole painting: a closed tab lost the history of two of the four sessions, so
  the video cuts from frame 834 to the finished picture. The total stroke count is unknown. —
  [blog post](https://kriskrug.co/2026/09/27/claude-painted-my-portrait-ms-paint/)
- Failures the author lists: a highlight that overshot and left an arc in the background, highlights
  that read as hard slabs or parallel bars, a background glow that came out as contour lines; the
  portrait stayed flat for three sessions until rim light was added. The author's judgement is that
  the result is not better than a script would have made. —
  [blog post](https://kriskrug.co/2026/09/27/claude-painted-my-portrait-ms-paint/)
- Not stated: the Claude model version, the harness by name, time, cost. —
  [blog post](https://kriskrug.co/2026/09/27/claude-painted-my-portrait-ms-paint/)

#### 6a. FormSculpt: CONFIRMED that it sculpts through MCP commands; it is its own application, and no head result exists

- `nodemode-dev/formsculpt`: a standalone open-source sculpting application (Rust engine, WebGL2
  viewport), described as an alternative to Nomad Sculpt and ZBrush, from the "FormAI family";
  copyright NodeAgentc, Inc., Apache-2.0; repository created 2026-10-21, version badge 1.27.0, 3
  stars. It does not drive Blender or ZBrush. —
  [FormSculpt README](https://github.com/nodemode-dev/formsculpt/blob/HEAD/README.md)
- What it exposes: the README says the window, the keyboard and an MCP server call the same 184
  commands. The agent skill's `sculpt_stroke` takes a path of 3D points in object space, optionally
  with a per-point pressure, and the engine places dabs every radius × spacing; `pick` ray-casts to
  find surface points; `get_view` returns a clay-shaded picture; changes need the person's consent in
  the window. This is an in-app stroke command with 3D points: no screen coordinates, no OS input. —
  [formsculpt-modeling SKILL.md](https://github.com/nodemode-dev/formsculpt/blob/HEAD/.agents/skills/formsculpt-modeling/SKILL.md)
- Head or face results: none. The README's hero image is an imported bust (credited as a CC0 Poly
  Haven model) with Clay Strips marks added to the hair and plinth and, per its caption, the face
  left untouched. No measurements of any agent sculpt are given. —
  [FormSculpt README](https://github.com/nodemode-dev/formsculpt/blob/HEAD/README.md)

#### 6b. "GPT-5.6 Sol" operating Blender through the GUI: CONFIRMED as a GUI demo of hard-surface modelling; the 750 tokens/s figure is disputed

- Original post: X user evayzh, 2026-07-10 00:20 UTC, a video of "GPT-Sol" making a cannon in Blender
  with CUA (computer use), said not to be sped up (804k views). —
  [original post](https://x.com/evayzh/status/2075374512401711203)
- The viral repost (kimmonismus, 2026-07-10 07:29 UTC, 797k views) added the claim of 750 tokens per
  second. — [repost](https://x.com/kimmonismus/status/2075482486901969066)
- GUI or script: both. Digg's roundup says the demo used GUI controls in Blender 4.5.4, not the
  Python API. A developer's explanation in that roundup (Nick Dobos, 2026-07-11) is that Codex
  computer use does not act one step at a time here: Sol writes small throwaway scripts that issue
  queued clicks, typing and Blender hotkeys. That is one commentator's account, not OpenAI
  documentation. — [Digg roundup](https://digg.com/tech/0fdp9fef);
  [explanation post](https://x.com/NickADobos/status/2075788239361958208)
- The same roundup carries a correction that the run was ordinary fast mode, not the 750+ tokens/s
  variant, and two posts calling it "Sol Ultra". — [Digg roundup](https://digg.com/tech/0fdp9fef)
- What was made and how good: a cannon, built with menus and hotkeys. Nothing was sculpted and no
  source assesses the model's quality; a later community roundup only describes it. I could not view
  the video. — [community roundup, 2026-07-12](https://pasqualepillitteri.it/en/news/7909/gpt-5-6-sol-community-projects)

### Inferences

- Splitting the items by how a stroke reaches the application: OS-level mouse input is used by the
  ViSculpt paper (Blender Sculpt Mode, PyAutoGUI), the three painting demos (2D paint programs) and
  the Sol cannon demo (menus and hotkeys, no sculpt strokes). In-app stroke APIs are used by the
  released ViSculpt code, the Scenario Blender and ZBrush skills and FormSculpt. Direct mesh or field
  edits are used by the Scenario blockout stages and the Zenn article. No item combines OS-level
  strokes with making a head.
- The ViSculpt authors moving from PyAutoGUI (paper) to `bpy.ops.sculpt.brush_stroke` through an
  add-on (release four days later) suggests they found the operator route more dependable or
  portable; the repository does not say why. Anyone citing ViSculpt as "GUI-driven" should say which
  artefact they mean.
- The Scenario 0.17 m flattening shows that a stroke sized in screen pixels fails silently when the
  view is not what the agent assumes. The same dependence on zoom applies to any OS-level stroke.
- The Blender Lab server neither blocks nor offers sculpting: a model can call any operator through
  code execution, subject to the same 3D-view context requirement the Scenario notes describe.
- The JS Paint post's mention of a JavaScript tool suggests a browser-control harness that offers
  one, such as a browser extension; the post does not name it.

### Gaps

- I did not run a new survey, as instructed. "No" means none of the listed items is such a case and
  none surfaced in the searches made while verifying them. It is not proof that no such demo exists
  on video platforms or social media.
- ViSculpt: I read the arXiv HTML text, not the figures, so I cannot say whether any figure shows a
  face edit beyond those named in the text. I checked the dependency list and the stroke path for OS
  input, not every file in the repository.
- Scenario: the test scripts, renders and comparison sheet the references cite are not public, so the
  quality of the heads cannot be judged from outside. No reference-comparison numbers exist.
- Blender developer statement on generative use cases: not found after the searches listed in 4b.
  It may be in a talk, a chat channel or a forum thread I did not reach.
- XDA: the Reddit post behind it was not reached (Reddit refused the fetch and search did not
  surface it), so the harness, the prompt and the $45 figure rest on XDA's summary.
- Decrypt: which harness ran Astra (Codex or the ChatGPT desktop app) and whether its strokes were
  single actions or scripted batches is not stated; the Sol explanation above cannot be assumed to
  apply to Astra.
- Sol demo: I could not watch the video, and the explanation of how computer use issued the input is
  third-party.

## For the closest precedent you confirm, what precision did it reach and how was that measured?

### Takeaway

None of the confirmed precedents measured a sculpt against a reference. The closest by input route
(ViSculpt) reports only a user-study score; the closest by subject (the Scenario head skill) reports
per-stroke vertex counts and internal form gates; the tightest numbers (the Zenn head) are
self-consistency gates on a mesh edited directly, not sculpted.

### Cited Findings

- ViSculpt, closest for OS-level strokes in a sculpting application: mean rating 7.53 ± 2.13 out of
  10 against 7.20 ± 2.19 for human artists' edits, from 48 raters on 20 tasks; a model-based rating of
  6.51 ± 0.87 against 6.54 ± 1.01. The paper calls its own grader a practical critic, not a measure of
  geometric correctness, and reports no distance to the artists' reference meshes. —
  [arXiv HTML, Section 4 and Table 1](https://arxiv.org/html/2608.24169v1)
- ViSculpt's positional precision is handled by construction, not measured: the anchor is the centre
  of the last quadrant of a recursive four-way choice, stopped at a preset size the paper does not
  give, and the comparison with direct coordinate prompting is one qualitative figure. —
  [arXiv HTML, Section 3.1 and the QuadLoc ablation](https://arxiv.org/html/2608.24169v1)
- Scenario Blender skill, closest for an agent making a head and then using real brushes: six test
  strokes moved 255 to 800 vertices each in the first run and 310 to 1,106 in the re-run, with a
  largest move of 0.021 H, measured by comparing vertex positions before and after in a GUI session.
  Other measured values are internal: raw voxel-remesh mirror error of at most 0.67 to 0.75 voxel
  (mean 0.05 to 0.07), face counts within 3 % of a formula, and a lower-face sphere-fit score of 0.057
  to 0.082 for known "balloon" jaws against 0.15 to 0.26 for the recipe's heads. —
  [procedures.md, P13](https://github.com/scenario-labs/skills/blob/HEAD/skills/dcc/blender/scenario-blender-sculpting/references/procedures.md);
  [SKILL.md, Numbers and Quality gates](https://github.com/scenario-labs/skills/blob/HEAD/skills/dcc/blender/scenario-blender-sculpting/SKILL.md);
  [critique.md, last list](https://github.com/scenario-labs/skills/blob/HEAD/skills/dcc/blender/scenario-blender-sculpting/references/critique.md)
- The same skill records its one quantified failure of aim: a 30 px stroke that flattened a 0.24 m
  head by 0.17 m because the view was 18.4 m away. —
  [procedures.md, P13](https://github.com/scenario-labs/skills/blob/HEAD/skills/dcc/blender/scenario-blender-sculpting/references/procedures.md)
- Scenario ZBrush skill: the only stroke measurement is a mesh volume change from 4.189 to 4.193 in
  one test; canvas-to-model aiming was measured for the front view only (207 px per model unit on a
  test sphere), other views are marked unverified. —
  [zb_stroke.py docstring](https://github.com/scenario-labs/skills/blob/HEAD/skills/dcc/zbrush/scenario-zbrush-expert/scripts/zb_stroke.py)
- Zenn head, tightest numbers but direct mesh edits: symmetry within a 0.05 mm gate, 0.70 mm eyelid
  margin against a 0.3 mm gate, neck seam gap 1.7e-7 m, crease angles of 2.0 to 4.1° RMS against 5°
  and 8° gates, on a head 0.2302 m tall. All are computed from the mesh itself with sections, ray
  casts and angles; none is a distance to a target shape. —
  [Zenn article, chapters 5 and 9](https://zenn.dev/yy7613/articles/c150ef962ccc1f)
- The painting demos and the Sol and FormSculpt items report no accuracy measurement of any kind. —
  [XDA article](https://www.xda-developers.com/someone-paid-45-for-claude-fable-52-to-make-an-ms-paint-image-and-the-results-arent-too-bad/);
  [Decrypt article](https://decrypt.co/377514/openai-gpt-6-astra-review-shockingly-good);
  [blog post](https://kriskrug.co/2026/09/27/claude-painted-my-portrait-ms-paint/);
  [FormSculpt README](https://github.com/nodemode-dev/formsculpt/blob/HEAD/README.md)

### Inferences

- At the skill's default head height of 0.24 m, 0.021 H is about 5 mm (my arithmetic), so the
  Scenario brush test shows strokes of millimetre-scale effect landing where intended on six
  occasions. It says nothing about accuracy against a target.
- A measurement of an agent-sculpted head against a reference mesh or image (surface distance,
  silhouette overlap, landmark error) does not appear in any item verified here. A project that
  reports one would be the first among these precedents to do so.
- The Zenn article shows that tenth-of-a-millimetre gates are reachable when the agent edits vertices
  directly and a person points at each defect; it is evidence for numeric gating, not for stroke
  control.

### Gaps

- ViSculpt's benchmark with artist-made before/after meshes would allow a geometric comparison, but I
  did not find it in the released repository, and the paper reports none.
- Scenario's vertex counts come from the author's own test script, which is not public, so they
  cannot be reproduced from the repository.
- The Zenn symmetry figure is a pass against a threshold; the measured value is not published.
