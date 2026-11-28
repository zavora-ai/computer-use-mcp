# Brush tests: Blender's Draw brush is predictable, and pass spacing makes the lumps

Status: tested, 2026-11-26, Blender 5.3.0 on macOS 26.2, one display at one pixel per point. These are the first two
tests proposed in [the research of 25 November](2026-11-25-agent-sculpting-limits-research.md) (M1 and M3). James
asked for them ("Run the tests"). They used a sphere, not a head. Every stroke was a real mouse or pen stroke sent by
this server (`mouse_strokes`). The read-back fixture only loaded the test file, set the brush and the view, and read
the mesh. The viewport stayed in its shaded Solid view throughout.

## Summary

- **The research's brush formula holds.** Over 9 conditions and 18 strokes, the height of one Draw stroke was 94% to
  102% of the prediction from Blender's source (object radius × strength² × pressure). Its width matched to within one
  mesh row (12.5 mm).
- **Strength is squared.** Halving the strength gave a quarter of the height (×0.26; a linear model says ×0.5).
- **Zoom changes the stroke in View units and not in Scene units.** At twice the zoom a View-units stroke was half as
  high and half as wide (×0.50). With the brush's Size Unit set to Scene it was unchanged (within 1.4%).
- **Pen pressure is linear.** Pressure 0.5 gave ×0.52.
- **The mouse route repeats exactly.** Every repeated stroke gave the same height to the micrometre.
- **The lumps come from the spacing between passes, not from dabs as such.** With passes one brush radius apart, long
  strokes and short dabs both left grooves (roughness about 4% of the raise, surfaces tilted 3° on average). With
  passes half a radius apart, both were smooth (0.2% to 0.3%, 0.3°). My hypothesis of 25 November, that separate dabs
  are lumpy because Blender evens overlap only inside one stroke, is true but small: dabs left three times the ripple
  of long strokes along a row, 0.2 mm on a 20 mm raise.

## How it was run

- **The sphere.** Radius 1 m, voxel-remeshed to an even 12.5 mm grid (121,640 vertices), symmetry off, in Sculpt
  Mode. Built in a separate background Blender by `skills/blender-sculpt/scripts/build-sphere.py` and loaded into the
  scratch Blender with its interface kept.
- **The brush.** The Draw brush from Blender's Essentials: spacing 10%, Adjust Strength for Spacing on, Smooth falloff,
  hardness 0. Blender's overlap factor for these settings is 0.2.
- **The view.** Front orthographic, 180 screen points per metre (360 at twice the zoom).
- **The strokes.** One straight stroke across the sphere's front, 1 m long, motion events every 3 points.
- **The measure.** Each vertex's movement along the sphere's normal, read from the mesh. The centre height is the
  median over the middle 40% of the stroke, in the two vertex rows 6.25 mm either side of its line.
- **Reset.** M1 undid each stroke with Cmd+Z and checked that the mesh was back to the start, exactly. M3 reloaded the
  file before each arm: every stroke is its own undo step and Blender keeps 32, so a dab grid cannot be undone.
- **Script.** `skills/blender-sculpt/scripts/brush-tests.mjs` (stages `open`, `m1`, `m3`, `m3b`).
- **Inputs.** Results, the log and the pictures are in [the inputs folder](2026-11-26-brush-tests-inputs/).

## M1: one Draw stroke, predicted against measured

Brush 60 points across (radius 167 mm at 180 points per metre). The prediction is the centre-line height of one pass
of dabs, laid 10% of the diameter apart and normalised by Blender's overlap factor, read at the measured rows' offset
from the line.

| Size unit | Zoom | Strength | Pressure | Radius (mm) | Predicted (mm) | Measured (mm) | Measured / predicted |
|---|---|---|---|---|---|---|---|
| View | 1 | 0.5 | 1 | 166.7 | 41.45 | 38.83 | 0.937 |
| View | 1 | 0.25 | 1 | 166.7 | 10.36 | 10.21 | 0.985 |
| View | 2 | 0.5 | 1 | 83.4 | 20.46 | 19.28 | 0.942 |
| View | 2 | 0.25 | 1 | 83.4 | 5.12 | 5.05 | 0.987 |
| Scene | 1 | 0.5 | 1 | 166.7 | 41.44 | 39.98 | 0.965 |
| Scene | 1 | 0.25 | 1 | 166.7 | 10.36 | 10.55 | 1.019 |
| Scene | 2 | 0.5 | 1 | 166.7 | 41.44 | 39.43 | 0.952 |
| Scene | 2 | 0.25 | 1 | 166.7 | 10.36 | 10.39 | 1.003 |
| View | 1 | 0.5 | 0.5 (pen) | 166.7 | 20.72 | 20.11 | 0.970 |

- **The radius.** In View units, the radius Blender wrote back after the stroke matched the one computed from the view
  to 0.1 mm.
- **The width.** The stroke fell to half its height 69 to 75 mm from its line (predicted 78), and to 1% at 143 mm
  (predicted 152). The measure is in 12.5 mm rows, so these agree to within one row. At twice the zoom in View units
  both halved (31 and 68 mm).
- **The shortfall.** It grows with the stroke's height against its radius: about 6% when the height is a quarter of
  the radius, 1% to 2% when it is a sixteenth. A likely cause, not tested: each dab lands on the ridge the earlier dabs
  raised, so the vertices still ahead of it sit a little further from its centre. Scene units read 2% to 3% higher
  than View units at the same radius, which I cannot explain.
- **Time.** About 1.0 s per stroke at 180 points per metre, 1.5 s at 360.

![M1: the same stroke at two zooms](2026-11-26-brush-tests-inputs/m1-zoom-and-units.png)

*Left: View units at 180 points per metre. Middle: View units at twice the zoom; the ridge is the same width on
screen, so half as wide on the sphere. Right: Scene units at twice the zoom; the ridge keeps its size on the sphere.*

## M3: the same raise as long strokes and as dabs

A 0.6 m by 0.44 m patch on the sphere's front was raised with a 40-point brush (radius 111 mm), in four arms. The
dab is `stroke_loop`'s: a 12-point drag. The half-radius arms used strength 0.354, so that twice the passes gave about
the same raise. The measures are taken in the middle of the patch (0.34 m by 0.30 m, covered by every arm):

- **Roughness.** The root-mean-square difference from a smooth quadratic surface fitted to the raise.
- **Along and across.** The same difference, split along the rows and across them.
- **Tilt.** The angle of that difference's local slope, which is roughly what shading shows.

| Arm | Strokes | Time | Raise | Roughness | Along rows | Across rows | Tilt, mean and 95th percentile |
|---|---|---|---|---|---|---|---|
| Long strokes, rows one radius apart | 5 | 2.3 s | 24.5 mm | 0.98 mm (4.0%) | 0.06 mm | 0.91 mm | 3.0°, 5.1° |
| Dabs, one radius apart | 30 | 3.9 s | 20.3 mm | 0.84 mm (4.2%) | 0.20 mm | 0.76 mm | 2.7°, 4.7° |
| Long strokes, rows half a radius apart | 9 | 3.8 s | 25.3 mm | 0.09 mm (0.3%) | 0.01 mm | 0.07 mm | 0.34°, 0.58° |
| Dabs, half a radius apart | 99 | 12.0 s | 40.7 mm | 0.08 mm (0.2%) | 0.04 mm | 0.05 mm | 0.30°, 0.73° |

![M3: pass spacing](2026-11-26-brush-tests-inputs/m3-pass-spacing.png)

*Columns, left to right: long strokes one radius apart, dabs one radius apart, long strokes half a radius apart, dabs
half a radius apart. Top row: front. Bottom row: turned 30° under the same light.*

- **The look agrees with the numbers.** One radius apart, long strokes leave grooves between the rows and dabs leave a
  waffle. Half a radius apart, both give a smooth plateau.
- **The dab arm at half a radius raised more.** Its dabs along a row nearly touch, so they add up like a stroke. Its
  tilt is still as low as the long strokes', at a raise 60% higher.
- **What it costs.** Half-radius dabs took 11 times the strokes of half-radius long strokes and 3 times the time.

## What this changes

- **Brush cards can be computed.** For Draw, a card is the formula: radius from the view (or from the scene size),
  strength squared, pressure. One test stroke confirms it. No hundred-sample calibration is needed, unless another
  brush disagrees with its own formula.
- **Use Scene size units for measured work.** A gain then holds at every zoom. In View units it changes with the zoom
  ratio, which explains why the earlier runs had to recalibrate after every zoom.
- **Space passes no more than half a radius apart**, and lower the strength to suit (each halving of the spacing
  doubles the raise, so divide the strength by √2). This is the rule the skill and `stroke_loop` need.
- **`stroke_loop`'s cover planner spaces passes too far apart.** The anatomy run gave it a footprint of 0.62 of the
  brush diameter (1.24 radii) and the planner places passes about one footprint apart. Here one radius apart already
  grooved the surface. That is a likely part of why the anatomy run's head looked lumpy; I have not re-run it to show
  it.
- **Long strokes are cheaper than dabs for the same smoothness.** Dabs still serve a small local correction.
- **The mouse route is not the weak one.** It repeated exactly. The research reported Blender's scripted stroke call
  giving different results for the same input, on Blender 4.2.3.

## What this does not show

- **One brush.** Only Draw. Clay Strips, Inflate, Grab and Smooth have their own formulas in the source, untested here.
- **One shape.** A smooth sphere at one mesh density, and raises far from any edge or feature. A head has ridges,
  hollows and thin parts, and dyntopo or multires would read differently.
- **Pen pressure on macOS only.** Windows and Linux pens are written and not run.
- **The tilt measure is mine.** It is a local plane fit 2 cm wide on the height differences, not a published measure.
  The pictures agree with it.
- **M2 (a Grab drag stopped on a measurement), M4 (the model judging the failed head from a sheet of views) and M5
  (the scan-derived targets) are not done.** M5 needs two downloads and James's yes.

## Follow-up: `stroke_loop` covers in rows half a footprint apart

James asked for the fix the same day ("Fix stroke_loop"). The old cover picked the worst place, modelled its passes as
a bell as wide as the footprint, took that much off the error around it, and picked again. That spaced passes about
one footprint apart, and the anatomy run's footprint was 1.24 radii. It also learnt its gain from short dabs, which
rise only about half as high as a long stroke.

**What the cover does now** (`coverField` in `src/session/stroke-loop.ts`):

- **Rows.** It reads the error on a square lattice `spacing` apart. The default is half the footprint, in whole
  points. For Draw a long stroke's footprint is about 0.86 of the radius, so that is a little under half a radius.
  The lattice is anchored on the worst place.
- **Passes per node.** Each node needs undershoot × error ÷ (rows' sum × gain) passes, rounded. Rows half a footprint
  apart add up to about 2.1 times one row's height.
- **Layers.** The passes are stacked as layers, and each layer's run of neighbouring nodes on a row is one long
  stroke. A row starts and ends on its outer nodes.
- **Budget.** The worst rows go first, up to `per_round` × `max_passes` presses a round, since each press is one undo
  step.
- **The last of the error.** When no node needs a whole layer, one pass goes on every other row, which is half a
  layer.
- **Learning.** The gain is fitted over the whole field as a long stroke's centre-line height. The model counts a
  stroke's ends as half height, as Blender's evened dabs give.
- **Stopping.** The loop stops and says why when even half a layer is more than the error left needs (lower the
  strength), or when what is left is narrower than the rows can work (a smaller brush).

**Checked first in a simulation.** The simulated brush lays Draw's Smooth-falloff dabs every 10% of the
diameter along a stroke, evened as Adjust Strength for Spacing does. The target is a plateau 0.1 high with 32-point
edges, the radius 24 points, the true gain 0.012 a pass. Roughness is measured as in M3: the rms left after a
quadratic fit, in the middle, two radii from any edge.

| Cover | Presses | Rounds | Roughness | Middle, against target | Gain learnt (true 0.012) |
|---|---|---|---|---|---|
| New, rows half a footprint apart (11 points) | 100 | 6 | 0.12% | −1.3% | 0.0141 |
| New, rows one radius apart (24 points) | 142 | 12 | 1.86% | −9.6% | 0.0147 |
| Old greedy cover, footprint as measured | 960 | 20, not finished | 5.42% | −25% | 0.0014 |
| Old greedy cover, footprint 1.24 radii | 960 | 20, not finished | 4.65% | −27% | 0.0014 |

- **The simulation agrees with the sphere where both were measured.** In an earlier version with a continuous
  stroke, the same plateau gave 0.24% at half a footprint and 4.55% at one radius. The sphere gave 0.3% and 4.0%.
- **The old cover is rebuilt from the code it replaced** and run on the same `plan()` and `learn()`. Its learnt gain
  fell from 0.0067 (a 12-point dab's own height) to 0.0014. The old cover handed `learn()` the error it aimed at, not
  the one it measured: given the measured error, the gain stayed at 0.0067. The place-by-place route always passed the
  measured error, so the fault went with the old cover.
- **Two faults found on the way, both fixed.**
  - Rows 11.25 points apart landed 11, 11, 11 and 12 points apart once rounded to screen points. Over three rounds at
    different offsets that left a 1.4% ripple, so the spacing and anchor are now whole points.
  - Rows that ran 6 points past their outer nodes nearly doubled the overshoot at a feature's foot (0.047 against
    0.025).
- **Edges narrower than the brush still overshoot at their foot,** by up to 12% of the raise here, because the
  brush's falloff reaches past them. A remove stroke or a smaller brush finishes them.
- **Files.** The script and its output are
  [stroke-loop-cover-sim.mjs](2026-11-26-brush-tests-inputs/stroke-loop-cover-sim.mjs) and
  [stroke-loop-cover-sim.txt](2026-11-26-brush-tests-inputs/stroke-loop-cover-sim.txt). A smaller version runs in
  `test/v8.0-strokes-and-measures.test.mjs`: 0.06% against 2.40%, in 68 presses against 107.

### Live in Blender, 27 November

James asked for it ("Run it live").

**Set-up.**

- **The sphere and the loop.** The same sphere as M1 and M3, in the scratch Blender, front orthographic at 180 points
  per metre. The server's own `runStrokeLoop` planned and learnt, and every stroke was a real `mouse_strokes` call
  (stage `cover` in `brush-tests.mjs`).
- **The measure.** One thing differs from the tool as shipped. `stroke_loop` reads depth with `measure_capture`, which
  needs Blender's mist view, and the viewport stays in its shaded Solid view while James watches. So the loop read the
  mesh's raise along the sphere's normal through the fixture, binned onto a 4-point screen grid. That measures the
  planner without the grey-level noise.
- **The brush.** Draw in Scene units, 0.222 m across (20 points of radius), strength 0.2. One long pass by the formula:
  0.111 × 0.2² × 0.97 = 4.3 mm.
- **The target.** A plateau 40 mm high, 0.72 by 0.56 m, with 0.12 m cosine edges (about one brush radius).
- **The loop's settings.** Tolerance 4 mm, `per_round` 7 × `max_passes` 4 (28 presses a round, under Blender's 32 undo
  steps), undershoot 0.6.
- **The control.** The same loop with `spacing` set to one radius.
- **Repeats.** Each arm ran twice, from a reloaded sphere, with identical results.

**Results.**

| Rows | Presses | Rounds | Time | Error against target, rms | Largest shortfall, overshoot | Deep middle: roughness, tilt |
|---|---|---|---|---|---|---|
| Half a footprint apart (8 points, 0.4 radius) | 68 | 6 | 18 s | 2.0 mm | 6.8 mm, 5.2 mm | 0.67%, 0.76° |
| One radius apart (20 points) | 66 | 8 | 19 s | 3.1 mm | 11.6 mm, 8.1 mm | 1.05%, 1.39° |

The deep middle is 0.24 by 0.14 m, inside the full-height part. Roughness there, after each round:

| Round | Half a footprint: middle raised | Roughness, tilt | One radius: middle raised | Roughness, tilt |
|---|---|---|---|---|
| 0 | 21.6 mm | 0.23%, 0.16° | 17.4 mm | 3.78%, 2.19° |
| 1 | 32.5 mm | 0.19%, 0.21° | 30.3 mm | 1.43%, 1.48° |
| 2 | 32.5 mm | 0.22%, 0.26° | 34.9 mm | 1.21%, 1.45° |
| 3 | 32.5 mm | 0.22%, 0.26° | 39.3 mm | 1.05%, 1.39° |
| 4 (the new cover's every-other-row round) | 37.6 mm | 0.67%, 0.76° | 39.3 mm | 1.05%, 1.39° |

![Live: the new cover (left) and rows one radius apart (right)](2026-11-26-brush-tests-inputs/cover-live.png)

*Top: front. Bottom: turned under the same light. Left: rows half a footprint apart; the middle is smooth, and a rim
stands at the foot of the edges. Right: rows one radius apart; grooves run across the middle.*

- **The layers are smooth live, as on the sphere and in the simulation.** Through four rounds the deep middle stayed
  at about 0.2% roughness and 0.2° tilt. That is M3's 0.3% for long strokes half a radius apart. The control's first
  round grooved the surface at 3.8%, close to M3's 4.0%.
- **The control recovers part of the way, because its rows move.** The lattice is anchored on the worst place each
  round, so the next round's rows land in the grooves. It ended at 1.05% with the grooves still plain in the picture.
- **The half layer costs smoothness for accuracy.** When less than a layer was left, one pass on every other row raised
  the middle from 32.5 to 37.6 mm (against 40), and took the roughness from 0.22% to 0.67%. Its rows broke into
  pieces where the error left varied along them (a middle piece from 1451 to 1499 points, short pieces at each side),
  and each piece's end tapers over a footprint. Half a layer was 5.5 mm. The error left was about ±3 mm and not even.
  That is the resolution of whole passes, and the loop said so: it stopped with "lower the brush strength".
- **The rim is the edge overshoot the simulation predicted.** At the foot of the 0.12 m edges the surface stands 5 mm
  over the target, 12% of the raise, the same share as in the simulation. A wider scoring window ([−0.17, 0.17] by
  [−0.12, 0.12]) reaches that rim and reads 1.82% for the new cover against 1.36% for the control. In the window inside
  it, the new cover is the smoother.
- **The gain model held.** Given 4.3 mm from the formula, the loop learnt 4.5 to 4.9 mm. M1 found Scene units reading
  2% to 3% high.
- **Files.** The results, with each round's strokes and the final raise map, are in
  [cover-live.json](2026-11-26-brush-tests-inputs/cover-live.json).

**What was left after this run.**

- **The half layer's steps.** The fix is fractional passes: see the next section.
- **An edge narrower than the brush overshoots at its foot.** It needs a smaller brush, or a remove stroke for the
  foot. The loop's message already says the first.

### Pen pressure: fractional passes, 28 November

James asked for it ("Try pen pressure"). The scratch folder had been cleared, so the sphere was rebuilt with
`build-sphere.py` and a new scratch Blender started. Its window sits elsewhere on the screen, and its interface has the
5.3 defaults (brush shelf, axis lines), so its captures look a little different from those above.

**Draw against pressure.** These are 0.6 m strokes across the sphere's front, Scene units, 0.222 m brush, strength 0.5
(stage `pen` in `brush-tests.mjs`). Each was undone and checked against the clean sphere before the next.

| Pressure | Centre height | Share of full pressure |
|---|---|---|
| Mouse (no pressure) | 27.07 mm | 1.000 |
| 1.0 | 27.07 mm | 1.000 |
| 0.75 | 20.75 mm | 0.767 |
| 0.5 | 14.05 mm | 0.519 |
| 0.25 | 7.06 mm (twice, the same) | 0.261 |
| 0.1 | 2.81 mm | 0.104 |

- **Height is in proportion to pressure from 0.1 to 1, within 5%** (a little above a straight line). A mouse stroke
  is a full-pressure stroke.
- **A pressure list along a stroke gives the profile it lists.** A ramp from 0.2 to 1 and its reverse came out as
  mirror images of each other. Along the line they read within the brush's own blur of a full-pressure profile scaled
  by the ramp (for example 23.5 mm against 23.7 mm nine tenths of the way along).
- **The release at full pressure adds nothing.** `mouse_strokes` releases a pen at pressure 1, so that Blender is
  left at full pressure. At 0.25 the stroke's end fell to 0.66 of its centre, against 0.69 at full pressure. A dab at
  full pressure at the release would have raised it.

**The pen cover.** With `add.pen`, each run on a row is drawn n times, n the most passes any place in it needs. Its
pressure list gives each place the share of those n passes it needs. The run keeps the places between needy ones down
to a twentieth of a pass, so rows do not break into pieces. There are no layers and no half layers. Learning models
each run as stretches at their own pressure.

Live, same sphere, plateau, brush (strength 0.2) and loop settings as the run above:

| Cover | Presses | Rounds | Time | Error rms | Deep middle: raise (target 40 mm), roughness, tilt | Wider window: roughness | Gain learnt (formula 4.3 mm) |
|---|---|---|---|---|---|---|---|
| Whole passes and a half layer | 68 | 6 | 18 s | 2.0 mm | 37.6 mm, 0.67%, 0.76° | 1.82% | 4.5 to 4.9 mm |
| Pen | 103 | 10 | 34 s | 1.8 mm | 39.3 mm, 0.27%, 0.38° | 0.94% | 4.3 to 4.4 mm |

![Live: whole passes (left) and the pen (right)](2026-11-26-brush-tests-inputs/cover-pen-live.png)

*Top: front. Bottom: turned under the same light. Left: whole passes with the last half layer; streaks near the
plateau's upper edge. Right: the pen; even, with faint row lines. Both keep the rim at the foot of the edge.*

- **At the same 68 presses the pen was already further on.** After its fourth round the deep middle stood at 39.3 mm,
  0.27% roughness and 0.37° tilt, against 37.6 mm, 0.67% and 0.76° for whole passes after all six of theirs. Its
  roughness never rose above 0.29% in any round.
- **The gain came out where the formula puts it.** 4.3 to 4.4 mm, against 4.5 to 4.9 for whole passes. The pen's
  rows are long, at the pressure each place needs, so the model of a run fits what Blender does.
- **Its last six rounds worked the corners for little.** Rows along the plateau's top and bottom edges and at its
  corners, at pressures of 0.05 to 0.3, took the worst error from 8.4 to 6.7 mm. The rounded corners are about a brush
  radius across, so they are the narrower-than-the-brush case. The loop stopped on three rounds with less than 1%
  change. Its message used to send the reader to the view and the calibration, and now names this case first.
- **It also exposed a `mouse_strokes` bug, now fixed.** A repeated stroke is drawn back the other way on odd passes,
  and the pressure list was spread along the pen's travel, so an uneven profile came out mirrored on every other
  pass. The list now stays with the places along the stroke.
- **Simulated as well.** In the simulation the pen cover left 0.10% roughness against 0.12% for whole passes, with a
  smaller overshoot (0.0085 against 0.0117 on a raise of 0.1) and shortfall (0.0123 against 0.0155), and learnt the gain to 0.0120 against a
  true 0.012.
- **Files.** [pen-pressure.json](2026-11-26-brush-tests-inputs/pen-pressure.json) holds the pressure strokes, each
  with its profile along the line. [cover-pen-live.json](2026-11-26-brush-tests-inputs/cover-pen-live.json) holds the
  two covers, with each round's strokes and pressure lists, and the final raise map.
- **What this does not show.** One brush (Draw with Blender's default linear pressure curve), on macOS. The Windows
  and Linux pens are not run. A brush whose pressure curve is not linear, or that takes size from pressure, needs its
  own test before `pen` is used with it.

**Scene units.** `stroke_loop` cannot set the app's brush, so the default is in the guidance: the blender-direct and
computer-use skills and AGENTS.md say to set Brush Settings › Size Unit › Scene for measured work. The label is read
from Blender 5.3 itself: the property is "Size Unit", with the choices View and Scene. The anatomy script
(`skills/blender-sculpt/scripts/anatomy-run.mjs`) still types its size in pixels in View units. Its loop does not zoom
mid-run, and its footprint factor is now 0.43 of the size, not 0.62 (the size is a diameter in 5.3).

## Practical notes

- **Blender keeps 32 undo steps, and every stroke is one.** A dab grid cannot be undone. Reload the file to reset.
- **Blender clears `bpy.app.driver_namespace` when a file loads.** Save the base mesh again after a reload.
- **The voxel mesh puts its rows between grid lines.** With a 12.5 mm voxel the rows near the equator sit at ±6.25 mm.
  A band narrower than one voxel can be empty.
- **The Essentials Draw brush takes its size from the shared setting.** `use_unified_size` is on, on the brush. The
  header shows the shared size, so set both.
