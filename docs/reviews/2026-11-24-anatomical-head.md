# An anatomical head: a target built from measurements, and a sculpt scored by them

24 November 2026. Blender 5.3.0, macOS 26.2, one display at one pixel per point. Branch `fix/blender-direct-input`.

The teacher in the video shows a learner how to make a head by eye. We do not have to copy his eye. A human head has
been measured, on thousands of people, with calipers and a tape; Blender can place a form exactly when its size is
typed. This note describes a method that starts from those two facts, what was built for it, and what the first run
reached. The short version: the method works end to end and gives numbers nobody else reports for an agent's sculpt.
**The head it produced today is a measured anatomical blockout, not yet an anatomically correct head.**

![The atlas for men (top) and women (bottom)](https://raw.githubusercontent.com/zavora-ai/computer-use-mcp/main/docs/reviews/2026-11-24-anatomical-head-atlas.png)

![The atlas (top) and the sculpt (bottom): front, three-quarter, side](https://raw.githubusercontent.com/zavora-ai/computer-use-mcp/main/docs/reviews/2026-11-24-anatomical-head.jpg)

## The method

**1. "Anatomically correct" is a list of measurements with tolerances.** The definition comes from the NIOSH
head-and-face survey (Zhuang and Bradtmiller 2005, Table VI): 2,543 men and 1,454 women, nineteen head and face
dimensions, each with a mean and a standard deviation. A head is correct in proportion when its dimensions are within
a stated number of standard deviations of the mean. The table is in `atlas.mjs` as printed, and a test checks it.

**2. The target is a head built to those measurements.** `skills/blender-sculpt/scripts/atlas.mjs` is a head as a
signed distance function: 31 rounded forms (braincase, face mass, brow ridges, cheekbones, zygomatic arches, mandible,
chin, the barrel of the teeth, lips, nose bridge, tip and wings, eyeballs under lids, ears, neck) and three hollows
(eye sockets, the bowl of each ear). Fifteen of its sizes are free. They are fitted by measuring the model and
correcting each size by its miss, with a gain under one: the same loop the sculpting uses.

**3. The same instruments measure the model and the sculpt.** Spreading calipers are the largest width in a region. A
tape is the convex hull of a slice (a tape bridges hollows) between the two tragions. The profile's landmarks
(glabella, sellion, pronasale, subnasale, both lips, the crease between them, the fold under the lip, pogonion,
menton) are the turning points of the midline, found in order. A landmark that is not there is reported as missing,
which is a finding about the sculpt.

**4. Type what a keyboard does exactly; stroke what it cannot.** The atlas lists each additive form as an ellipsoid
with a centre, three radii and at most two rotations. Those are typed in Object Mode (Shift+A, S, R, G with numbers),
joined and remeshed. Strokes then do what primitives cannot: blend the forms (Smooth), match the outline from the
front and the side (Grab, `stroke_loop` on outline gaps), and match the surface between the outlines (Draw,
`stroke_loop` on a depth field whose target is the atlas rendered in the same view).

**5. The error is read at the scale of the brush.** New in the server: `stroke_loop {smooth}`. Each place takes the
weighted mean of the errors within the brush's width, so a wide brush moves the wide part of the miss and leaves the
narrow part to a narrow brush. Passes run wide to narrow, with a light Smooth pass between them.

**6. Three numbers, because one lies.** Distance to the atlas in millimetres at life size, by part. The survey
dimensions in standard deviations. And how far the surface *faces* from where the atlas faces at the same place, in
degrees. The third was added after the first run: a lumpy face scored 2.75 mm and looked nothing like a face.

## What the research says, and what is ours

The earlier review (`2026-11-22-agent-sculpting-research.md`) gives the patterns that carry over: measure a dense
field and not an outline (Visual Sculpting, Unique3D), plan through a measured stroke model in short batches, go
coarse to fine in the tool and in the target, keep a quality measure beside the fit, and take the off-outline target
from a prior. This method uses all five. What it adds:

- **The prior is anatomy, not a generated mesh.** Published systems take the off-outline target from a learned
  generator and call it approximate. Here it is a model fitted to a population survey, with its residual to each
  measured dimension stated.
- **Virtual anthropometry as the score.** Face reconstruction benchmarks report scan-to-mesh distance. Nobody reports
  an agent's sculpt against anthropometric norms with the instruments' own definitions.
- **The target's parts list is the plan.** The same 31 forms that define the atlas are the typed start.
- **Facing error as the surface check.** Depth says where the surface is; the angle to the atlas's normal says whether
  it is a surface. It needs no person and no second view.

## The atlas against the survey

Read by the instruments on the fitted model (men; women in brackets). Fourteen of the nineteen dimensions have an
instrument; nose breadth, lip length, interpupillary distance, nasal root breadth and maximum frontal breadth are
sizes the model is built with, and are not scored.

| | Men | Women |
|---|---|---|
| Dimensions within 0.5 SD of the survey mean | 14 of 14 | 13 of 14 |
| Dimensions within 1 SD | 14 of 14 | 14 of 14 |
| Mean distance from the mean | 0.12 SD | 0.21 SD |
| Worst | minimum frontal breadth +0.44 SD | bigonial breadth +0.66 SD |
| Profile landmarks found | 10 of 10 | 10 of 10 |

Two things the fit found by itself: a braincase squarer than an ellipsoid (exponent 2.76, from head circumference and
the coronal arc), and a vertex 125.7 mm above the tragion.

## The run

One head, men's atlas, at 13.6 times life size in Blender (2.28 window points per millimetre). The stroke counts are
strokes the server made; times are the stages' own.

| Stage | How | Strokes | Time | Mean distance | Facing | Within 0.5 SD | Landmarks |
|---|---|---|---|---|---|---|---|
| Typed start | 31 primitives, 203 typed transforms | 0 | 173 s | 4.60 mm | 18.6° | 10 of 14 | 10 of 10 |
| Blend | Smooth, 40-point brush, two light rounds, front and side | 88 | 73 s | 4.65 mm | 16.7° | 8 | 8 |
| Outline | Grab 420 then 210, `stroke_loop` on gaps, both views | 80 | 46 s | 2.76 mm | 15.9° | 8 | 8 |
| Depth, then Smooth, twice | Draw 80 (error at 50 points), Draw 45 (at 28 points) | 80 + 46 | 67 s | 2.64 mm | 15.5° | 9 | 5 |

Outline overlap after the outline stage: 98.1% from the front (1.4 mm rms) and 97.6% from the side (1.8 mm rms). Both
depth passes converged: 2.3 to 1.1 mm rms at brush scale in 22 strokes, then 1.4 to 0.8 mm in 58.

The final sculpt, by part:

| Part | Mean distance | Bias | Facing |
|---|---|---|---|
| Mouth | 0.58 mm | +0.47 | 10.6° |
| Nose | 0.61 mm | -0.36 | 10.4° |
| Ears | 1.32 mm | +0.16 | 37.2° |
| Brow and forehead | 1.76 mm | -1.73 | 8.9° |
| Chin and jaw | 1.88 mm | -1.40 | 14.3° |
| Eyes | 2.25 mm | -1.72 | 34.4° |
| Neck | 2.36 mm | -0.62 | 9.4° |
| Cheeks | 2.54 mm | -2.51 | 10.4° |
| Cranium | 3.24 mm | -1.77 | 18.2° |

Dimensions: 13 of 14 within one standard deviation, 9 within half. The one outside is bizygomatic breadth (-7.6 mm,
-1.1 SD): the cheekbones are too narrow. Missing landmarks: both lips, the crease between them, the fold under the
lower lip and pogonion. The typed lips were there (ten of ten after typing) and the Smooth and Draw passes at this
zoom wore them into one mound.

## What it is, plainly

- From the side it is a human profile: forehead, brow, a nose with a bridge and a tip, an upper lip, a chin. From the
  front it has brow ridges, a nose with wings, cheekbones and a chin.
- The eyes are not formed, the lips are a mound, the ears are discs with no hollow, the cheekbone ridge and the chin
  are lumpy, the top of the head has a dent from the outline pass, and the base of the neck is notched.
- The numbers agree with that. Facing error is 34° at the eyes and 37° at the ears, against 10° at the nose and
  mouth. A finished surface should be under about 8° everywhere (the smooth test patch reads under 6°).
- These distances are to our own atlas, not to a scanned person. The face-reconstruction baselines in the research
  review (0.76 to 1.21 mm, scan to mesh) measure something else; the two are not comparable yet.

## What went wrong on the way

1. **The top of the head was under Blender's tool header**, which is drawn over the top 52 points of the viewport, so
   the outline read flat-topped. The head now sits below it.
2. **The brush shelf covered the neck's base** in Sculpt Mode. The outline loop made 112 strokes pulling at a gap that
   was a strip of the interface. An overlay of target on capture showed it in one look. The shelf is hidden now.
3. **Blender crashed once** in its own dependency-graph update (macOS crash report of 08:40). The likely trigger was a
   mode toggle in my read-back script; it is gone, and there was no second crash.
4. **Six typed masses and Draw dabs made a lumpy mask**: 2.75 mm mean distance and ringed craters for eyes. Dabs from
   one view cannot build a nose or a jaw edge. This is what led to typing all 31 forms and to the facing measure.
5. **The depth pass built a lump at each jaw corner.** In the front view the atlas's jaw edge lies over the neck, so a
   cell there reads tens of millimetres short when the sculpt's jaw is a little narrow. That is an edge between two
   surfaces, not missing depth. For now those cells are left out; the fix is to detect them (a jump in the target
   field that the measure does not share) and leave them to the outline of another view.
6. **Smooth at strength 0.6 erased the features** (ten landmarks to five). Two light rounds at 0.3 keep eight.

## What is not verified

- The survey gives no profile depths, ear sizes or lip heights. The atlas takes those from design values in `DESIGN`
  (sellion 21 mm above the tragion, subnasale 9 mm ahead of sellion, an ear 62 by 36 mm, and so on). They are marked
  unverified in the code and no score is given against them. Farkas's tables or ANSUR would settle them; neither
  could be read today (one page refused the fetch, one is a 400-page scan).
- The atlas is a smooth head: no eyelid edge, nostril, lip border or ear fold. Matching it exactly would give a clean
  base head, not a portrait.
- Head circumference in the survey is over hair; the model's squareness is fitted to it as if it were skin.
- One run, one head, one machine. Stroke counts and times will vary.

## What to do next

1. **Zoomed feature passes.** A lip is 19 points tall at this zoom. Box-zoom onto the eyes, the mouth and each ear
   (at least 100 points per feature), read the new mapping, and run the depth loop there with a 15 to 20 point brush.
2. **Inner edges.** Detect cells where the target jumps and the measure does not, and hand them to the outline from
   the view that shows that edge.
3. **A facing guard in the loop.** `stroke_loop {guard}` can already watch a number each round; give it the normal
   view against the atlas's normals, so a round that roughens the surface is undone.
4. **A hollow is a stroke job**: the eye sockets and the bowl of the ear, from the view that faces them.
5. **A finer target.** A scan-derived mean head (for example ICT-FaceKit's neutral mesh, licence to be checked) would
   replace the atlas's surface while its landmarks and scorecard stay. That needs a download, so it needs a yes.
6. **The unverified design values**, from Farkas or ANSUR.

## What changed in the code

- `src/session/stroke-loop.ts`, `src/session.ts`, `src/registry/definitions.ts`: `stroke_loop {smooth}` and
  `smoothPlaces`, with a test (the wide brush is given the wide miss; a hole in the measure is left out of the mean).
- `skills/blender-sculpt/scripts/atlas.mjs`: the survey table, the head model, the fit, views and depth maps, the
  instruments, the scorecard, distance and facing by part, the list of typed primitives, a PNG writer.
- `skills/blender-sculpt/scripts/atlas-fit.json`: the fitted sizes for men and women.
- `skills/blender-sculpt/scripts/anatomy-run.mjs`: the run, stage by stage (`setup`, `typed`, `outline`, `depth`,
  `smooth`, `score`, `look`, `save`, `load`).
- `test/v8.0-anatomy-atlas.test.mjs`: six tests. `test/v8.0-strokes-and-measures.test.mjs`: one more (19).

The run's log, scorecards, mapping and final `.blend` are in `2026-11-24-anatomical-head-inputs/`, with the three
pictures of what failed. The fixture set scenes up and read the mesh back; every change to the sculpt after the typed
start was a mouse stroke.

## Sources

- [Zhuang and Bradtmiller, Head-and-Face Anthropometric Survey of U.S. Respirator Users, J Occup Environ Hyg 2005;2(11):567-576](https://stacks.cdc.gov/view/cdc/190020) (Table VI; the text extracted from the paper is in the inputs folder)
- [Weinberg et al., comparison of the 3D Facial Norms with Farkas's norms, 2019](https://pmc.ncbi.nlm.nih.gov/articles/PMC6571015) (read for what it says about the two datasets; it has no table of means)
- `docs/reviews/2026-11-22-agent-sculpting-research.md` and its notes, for the closed-loop patterns
