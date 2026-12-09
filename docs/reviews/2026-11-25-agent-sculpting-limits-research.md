# How others handle the limits of agent sculpting, and what it changes here

Status: research, 2026-11-25. Nothing proposed here is built or tested. It follows
[the anatomical head run](2026-11-24-anatomical-head.md), which James stopped on 24 November ("looks errible, just
stop!"), his question the next day ("is there limits to blender tool interactions with compter use? what can you do?
is it force estimation?") and his ask: "developers are handling this issue - do a deep research". It builds on
[the research of 22 November](2026-11-22-agent-sculpting-research.md) and does not repeat it.

How it was done: five research threads from primary sources (scripted shaping in Blender, real-time control of
gestures, models of what a stroke does, how agents are given sight of 3D form, head targets and their licences), then
three confirming passes that re-opened the sources for 54 claims. 14 of the 54 needed a corrected value, label, scope
or source, and the corrected forms are used here; one licence page could not be opened. Blender's brush code was read
at the `v5.3.0` tag. The full report (about 10,000 words, every claim linked and graded) and the eight notes files are
in [the inputs folder](2026-11-25-agent-sculpting-limits-research-inputs/). "Not re-checked" below means one
researcher read it and no verifier re-opened it.

## Summary

- **It is not force estimation.** In robotics that term means working out contact force in newtons. The one paper
  that does it for clay ([Twente, 11 Nov 2026](https://arxiv.org/html/2611.15650)) has an error of 1.9 N (root mean
  square) and does no shaping with it. Every system that shapes clay to a target commands a position or a depth and ignores force. What
  I was doing is fitting a model of what an action does, then planning with it.
- **The effect of a Blender stroke is a formula, and I was fitting it by trial.** At v5.3.0 a Draw dab moves the
  surface by the brush radius times the strength slider squared times the pressure. Grab moves it by where the pointer
  went. Zoom enters only through the radius, and one brush setting removes it.
- **People cannot see inside a short stroke either.** A visual correction starts after about 150 ms. What recorded
  sculptors do differently is look after every stroke and change the view about every third stroke.
- **Scripted strokes are not the fix.** I recommended testing them on 25 November. The projects that measured
  Blender's stroke call rejected it, and the mouse route is the one on which Blender itself spaces and evens the dabs.
  I withdraw that recommendation.
- **Looking more does not help; numbers given with the picture do.** The best model matches an object's pose from
  its outline 17% of the time where people manage 100%. Agents that looked 75 times per object did worst.
- **A far better target than 31 forms exists and may be shipped.** Google's GNM Head mean (Apache 2.0) and the five
  NIOSH headforms (labelled public domain) are built from scans.
- **Nobody has done this.** No agent-sculpted head measured against a reference, no feedback inside a stroke on a
  creative application, no brush model checked against a stroke. Each is still open for this server to be first.

## The four limits, and what others do

| Limit | How others handle it | What has evidence | What nobody has done |
|---|---|---|---|
| Cannot see during a stroke | Short strokes with a look between batches, or no strokes at all | A script written by the model that reads the screen and acts between its turns: live pass rate 9.0% to 31.0%, against 75.0% with the clock paused ([Gym-Anything-RT](https://arxiv.org/html/2610.37567v1)). Robots commit the start of a plan and re-plan the rest | Feedback inside a stroke on a live creative application. A measured "hold, look, adjust, release" |
| Must estimate each stroke's effect | Fixed expert strengths, a model's guess, or a model fitted from about 100 samples | A written stroke model with seven fitted constants halves the error for marker strokes (no gain for brush strokes) ([Spline-FRIDA](https://arxiv.org/html/2412.00597v2)). Commanding depth, not force. Blender's own formula | A forward model of a sculpt brush checked against strokes |
| No depth, weak judgement of form | Sheets of several views, measurements beside renders, a separate critic | Measurements with the image: error 0.0150 to 0.0084. Camera pose written on each view: 0.0199 to 0.0077 ([3DHarnessBench](https://arxiv.org/html/2609.06535)). A computed surface-disagreement map agrees with people 83.0% of the time, a model looking at renders 46.9% ([Eval3D](https://arxiv.org/html/2504.18509)) | Any critic study on an organic sculpt. Automatic critique of a head |
| The target was an analytic head | Generated heads with a clean template wrapped on, parametric rigs | GNM mean fits held-out scans to 0.75 mm. NIOSH headforms within 3 mm of their means. Generators 4.83 to 7.65 mm from scans | An agent-made head scored per region against a scan-derived reference |

No language model fits inside a stroke. A frontier computer-use turn is about 11.5 s per batch of actions; the only
loop that fits several looks into a 0.5 to 2 s stroke is local capture and input with no model, at 39 to 47 ms (not
re-checked). That is what `stroke_loop` already is.

Looking after every stroke is not enough without a number. A painting benchmark returns the canvas to the agent after
every single stroke, with no time limit, and the best model ends at 0.535 where filling the canvas with the
reference's mean colour scores 0.534 and a trained painting policy 0.665 ([EASEL](https://arxiv.org/html/2608.25417)).
Its authors place the bottleneck in sustained correction, not in seeing.

## What I told James on 24 and 25 November that this corrects

| What I said | What the evidence says |
|---|---|
| "Every freehand stroke is estimated": test stroke, measure, scale | Blender's brush is a formula in its source. Compute the effect from the settings and the view, and use one test stroke to confirm it |
| "The hard limit: I cannot see during a stroke", given as the reason for the lumps | A person's correction starts after 147 ms ([Franklin et al. 2016](https://pmc.ncbi.nlm.nih.gov/articles/PMC4764656/)), so a short dab is blind for people too. Recorded experts make 20.4 strokes a minute and move the camera once per 3.1 strokes ([SculptStat](https://ar5iv.labs.arxiv.org/html/1601.07765)). The lumps have another candidate cause, below |
| "Blender's scripting can place a brush stroke at an exact point with an exact strength", and my recommendation to test it | On Blender 4.2.3 the same input gave four different results, and a stroke returned success and changed nothing ([pi-blender ADR 0002](https://raw.githubusercontent.com/luxuride-pi-extensions/pi-blender/master/docs/adr/0002-brush-stroke-is-not-an-authoring-path.md)). A scripted stroke is one dab per point with none of Blender's spacing. Not re-measured on 5.3 |
| See better by turning depth into pictures (contour lines, lump maps) | For six small open models a depth map as a picture costs 6 to 27 points or changes nothing, and one sentence giving the depth order adds 4.6 to 26.7 ([depth told, not shown](https://arxiv.org/html/2607.11173v1)). Not tested on frontier models |
| Always show the sculpt beside the teacher's frame in one image | Two images joined side by side score 68.2 where the same two sent separately score 71.3 ([VLM-SubtleBench](https://arxiv.org/html/2603.07888)). Measured on photographs, not renders. Send the reference as its own image |
| Look often, after every few strokes | Looks by the model are not a lever: the best agents inspected 13 to 26 times per object, the worst 75. A local measurement after every stroke is what the evidence supports |
| (22 November) The only agent tool that sends pen pressure | One of two. A Windows fork of Cua Driver sends pen pressure and tilt ([FORK.md](https://github.com/alexshpunt/cua/blob/pi-computer-use/FORK.md)); it has no capture during a gesture and no measurement |

## Blender's brush, as read at v5.3.0

With s the strength slider, p the pressure (through the pressure curve), o an overlap factor:

| Brush | Strength per dab | What it means |
|---|---|---|
| Draw, Draw Sharp, Layer | s² × p × o | Each dab moves the surface by radius × this. Halving the slider quarters the height |
| Clay Strips | 0.3 × s² × p^1.5 × o | |
| Clay | 0.25 × s² × p⁴ × (1 + o) / 2 | A light pen barely registers |
| Inflate | 0.25 × s² × p × o (0.125 subtracting) | |
| Smooth | s² × p | Depends on mesh density |
| Grab | s, not squared; no pressure, no overlap | The surface moves by where the pointer went, at the depth of the grab point |

Three facts complete it, all from the source
([sculpt.cc](https://raw.githubusercontent.com/blender/blender/v5.3.0/source/blender/editors/sculpt_paint/mesh/sculpt.cc),
[paint_stroke.cc](https://raw.githubusercontent.com/blender/blender/v5.3.0/source/blender/editors/sculpt_paint/paint_stroke.cc)):

- **The radius is set once per stroke.** It is the brush's pixel radius projected at the depth of the first dab. With
  the brush's Size Unit set to Scene, a stored scene-unit radius is used and the view drops out. In the default mode,
  zooming in by two halves both the width and the height of the same stroke. That is why a gain measured at one zoom
  was wrong at another.
- **The overlap factor is one number per brush.** Blender works it out from the spacing and the falloff so that dabs
  laid one spacing apart in a stroke add up evenly. It reads neither the mesh nor any earlier stroke.
- **So separate short dabs get no evening between them.** This is an inference from the code, not a test. It is a
  candidate cause of the lumps, and an argument for fewer, longer strokes. The clay robots that work in many small
  separate actions are lumpy too, and each paper names a missing smoothing or finishing action.

The forward model that follows (one pass of Draw raises the centre line by about radius × s² × p: 1.25 cm for a 5 cm
radius at strength 0.5 and full pressure) has not been checked against a measured stroke. Grab and Elastic Deform are
the most computable brushes: their result is a displacement set by geometry.

## Targets and starting meshes

| Option | Licence as its source states it | Accuracy stated | Caveats |
|---|---|---|---|
| [GNM Head](https://huggingface.co/google/gnm-v3) mean (Google, July 2026) | Apache 2.0 for code and weights; an MIT notice for third-party tongue meshes | 0.748 mm mean on 15,000 held-out scans, against 0.971 for FLAME on the same test | The authors' own test, facial region only. Units undocumented (not re-checked). The weight file was not opened |
| [NIOSH digital headforms](https://stacks.cdc.gov/view/cdc/223510) (five sizes) | Record labelled Public Domain; NIOSH asks to be acknowledged | All dimensions within 3 mm of the size category's means | Where the mesh files are served from was not established. Each is an average of five scans |
| [FLAME 2023 Open](https://flame.is.tue.mpg.de/modellicense.html) | Creative Commons Attribution with two added bans; binds on download; needs sign-up | The 2020 template scores 1.21 mm median on NoW | The heaviest terms of the open options |
| [MakeHuman](https://static.makehumancommunity.org/about/license.html) base mesh | CC0 | None published | Made by artists, not a scan statistic. A starting mesh, not a measure |
| Blender's Human Base Meshes | Reported CC0, **not confirmed** | None | Do not ship on the reported licence |
| A general image-to-3D generator | Not researched | 4.83 to 7.65 mm from scans on the head ([Head Anything](https://arxiv.org/html/2611.31143), 23 Nov 2026) | Eyes fused, hair as geometry; every pipeline wraps a template onto it |

The 31-form atlas fixes the distances the survey measured and leaves every surface between them unspecified. A mean
mesh closes that gap. Production artists start a realistic head from a base mesh, not a sphere (from a search
summary, unverified), and one finished portrait is about a month's work (not re-checked).

A warning from this week: an agent-built face in a game project passed 62 tests with about 7 cm of skull missing
under the hair ([issue](https://github.com/RonildoBraga/lauder/issues/142)). Passing numbers and looking right came
apart there as they did here.

## What to test first

Five small measurements would settle most of what the research leaves open. Each would be a first in print.

| # | Test | What it decides | Needs |
|---|---|---|---|
| M1 | Predicted against measured Draw height on a sphere, at two strengths and two zooms, in View and Scene size units | Whether brush cards can be computed instead of sampled, and whether Scene units remove zoom | A few dozen strokes in the scratch Blender |
| M2 | A Grab drag paused with the button down: does the surface hold, and how close does a stop on a measurement land | Whether feedback inside a stroke is possible at all | Strokes in the scratch Blender |
| M3 | The same change made as many short dabs and as a few long strokes, scored by roughness | Whether separate dabs cause the lumps | Strokes in the scratch Blender |
| M4 | The saved failed head shown to a model as one front capture, and as a labelled sheet of views with a per-region table in words | Whether the model then names the faulty region | View changes only, no strokes |
| M5 | The distance between the GNM mean, the NIOSH Medium headform and the 31-form atlas | How much of the error belonged to the target | Two downloads, no Blender |

M1 and M3 come first. They test the two findings that explain the lumps, on a sphere, with the viewport shaded.

**Done 26 November ([brush tests](2026-11-26-brush-tests.md)).** M1: the formula held within 6% over 18 strokes,
strength is squared, Scene units remove zoom. M3: the lump hypothesis above is true but small; the spacing between
passes is what makes the lumps (one radius apart grooves the surface, half a radius apart is smooth, for long strokes
and dabs alike).

## Changes to the earlier proposals

- **R3 (brush cards).** A card is computed from the formula and confirmed by one stroke. It is not built from a
  hundred samples unless M1 fails.
- **R5 (a better look at each gate).** Not one side-by-side image. The reference goes as a separate image, the views
  are a fixed sheet with the camera named on each, and the error table goes as words. One question per region, with
  "no difference" allowed. Measurements overrule the look.
- **R1 and R2 (fields).** Depth and normal fields stay as measures. They are not shown to the model as pictures.
- **R6 (stop a drag on a measurement).** Moves up. Nobody has measured it, and Grab is the brush whose result is set
  by the pointer.
- **The skill.** Scene size unit; few long strokes; Grab and Elastic Deform before Draw for form; a measured Smooth
  pass as the finishing action; a view change every few strokes.
- **The claim.** "The only agent tool that sends pen pressure" becomes "one of two", dated.
- **The bridge.** Unchanged, and better supported: numbers from the geometry are the first-ranked substitute for a
  look, and reading them does not change what a person watching the viewport sees.

## What this does not show

- **The brush model is read from source and has not been checked against a stroke.** The lump mechanism is a
  hypothesis.
- **A search is not proof of absence.** Reddit, X and YouTube were not searched, and video-only work would be missed.
- **The seeing results are not on sculpts.** None of the benchmarks uses an organic free-form surface, and the
  mesh-judging ones stop at mid-2026 models. The depth result is on small open models.
- **The stroke-call measurement is on Blender 4.2.3** and gives no size for the difference. Nobody has repeated it on
  5.3.
- **GNM's accuracy is its authors' own test.** How far the open mean heads are from each other is unknown.
- **Normal-coloured views have no number behind them.** The paper that recommends them reports no before and after.
- **Pages read through a summarising reader.** The researchers read most pages that way. The verifiers for Blender's
  source, the licences and the stroke-effect numbers read raw text; the verifier for the 22 gesture and sight claims
  could not, so those numbers are as the reader returned them.

## Open questions for James

1. **May the two targets be downloaded, to measure only?** The GNM Head weights and the NIOSH headforms. I do not yet
   know the file sizes, or for NIOSH where the meshes are served. I will state the name, source and size of each file
   and wait for a yes before fetching anything.
2. **Sphere or base mesh?** Professionals start a realistic head from a base mesh. Starting from MakeHuman's CC0 head
   would change what the showcase claims: sculpting a likeness and features onto a head, not making a head from
   nothing. The standing answer of 23 November is that a reference is for measuring only.
3. **Run M1 and M3?** The run is stopped, so they need a yes. They are strokes on a sphere, not a head.

Files: the report is `2026-11-25-agent-sculpting-limits-research-inputs/reports/Agent sculpting limits and workarounds.md`;
the five research notes and three confirming passes are in
`2026-11-25-agent-sculpting-limits-research-inputs/research_notes/Agent sculpting limits and workarounds/`.
