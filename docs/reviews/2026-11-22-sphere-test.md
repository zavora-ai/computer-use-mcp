# The sphere test: can an agent sculpt by hand if it measures instead of guessing?

2026-11-22, Blender 5.3.0 on macOS 26.2, a 1 m sphere remeshed at voxel 0.04 (12,056 vertices), X symmetry on. This is
the test [the sculpting plan](2026-11-22-blender-sculpting-plan.md) put first. Every stroke, view change, brush choice
and typed size went through computer-use-mcp (`mouse_drag`, `key`, `click`, `type`, `run_steps`, `screenshot`). A
Python fixture inside Blender set the scene up and read the mesh back as the truth to compare with; it made no stroke.

## Result

Yes, on this test. With a measured card for the brush and a loop that undershoots, measures and corrects, 27 Draw
strokes built a nose-shaped bump to within 2.0 cm of a target profile at its worst point and 6 mm on average (1% and
0.3% of the sphere's height) in 37 seconds, with no stroke undone and no model turn inside the loop. The loop's eye was
a screenshot: the outline of the mesh read from pixels. Run with Blender's own vertex data as the eye instead, the same
loop also made 27 strokes (the first ten rounds identical) and ended at 1.7 cm and 5.8 mm. The two eyes never disagreed by more than 3.6 mm.

![The bump after 27 strokes](2026-11-22-sphere-test-nose.png)

| | First face run | This test |
|---|---|---|
| Tries per stroke | 3 to 6 | 1 (27 of 27 kept, none undone) |
| What told the agent what a stroke did | a model looking at a screenshot | a measurement, 0.45 s per call |
| Strokes per minute | a handful | about 43, with a measure after every 1 to 5 |
| Error against the target | found by the person | 2.0 cm max, 6 mm RMS, measured |

It is a sphere and one feature, not a face. What it shows is the method, not the result on a head.

## Brush cards, measured by the screen

One stroke per trial at the outline (Grab) or at the centre of the front view, read in the side view (the rest).
290 px per metre. 19 trials took 75 seconds in all. "Mesh" is the fixture's reading of the same stroke.

| Brush | Size (px, a diameter) | Strength | Stroke | Screen | Mesh |
|---|---|---|---|---|---|
| Grab | 100 | 0.5 | 40 px drag | moved 13.8 px (0.34 of the drag) | |
| Grab | 100 | 0.5 | 80 px drag | 32.0 px (0.40) | |
| Grab | 100 | 1.0 | 80 px drag | 68.1 px (0.85) | |
| Grab | 200 | 1.0 | 80 px drag | 73.7 px (0.92) | |
| Draw | 100 | 0.5 | 60 px, 1 pass | +3.8 cm | +3.9 cm |
| Draw | 100 | 0.5 | 60 px, 3 passes | +10.8 cm | +11.0 cm |
| Draw | 100 | 1.0 | 60 px, 1 pass | +10.4 cm | +10.4 cm |
| Draw | 200 | 0.5 | 60 px, 1 pass | +5.8 cm | +6.0 cm |
| Draw, subtract (Ctrl) | 100 | 0.5 | 60 px, 1 pass | -1.4 cm | -3.8 cm |
| Clay Strips | 100 | 0.5 | 1 pass / 3 passes | +1.0 / +2.8 cm | +1.1 / +2.8 cm |
| Clay Strips | 100 | 1.0 | 1 pass | +4.0 cm | +4.0 cm |
| Inflate | 100 | 0.5 | 1 pass | +1.0 cm | +1.2 cm |
| Crease Polish | 100 | 0.5 | 160 px across | -4.8 cm | -4.8 cm |
| Crease Polish | 100 | 1.0 | 160 px across | -9.2 cm | -11.6 cm |

What the cards say:

- **Grab moves a fixed share of the drag**: about 0.45 per pixel after a 10 px start at strength 0.5, about 0.9 at
  strength 1.0, and the bump is as wide as the brush. The first run found "a third" by accident after hours.
- **Draw adds in proportion**: three passes add three times one pass, and strength 1.0 adds about 2.7 times 0.5.
- **The outline reads bumps to about 2 mm and cannot read a dent.** A dent's rim hides its floor (-1.4 against -3.8 cm).

## A depth view on the screen

Blender 5.3's viewport has a Mist pass (Material Preview, Render Pass ▸ Mist). With a linear mist it shows distance as
gray. Calibrated on the untouched sphere, whose shape is known, the gray at a pixel gives the depth there:

| Dent dug with Draw, subtract | Screen (Mist) | Mesh |
|---|---|---|
| 2 passes | 3.5 cm | 3.3 cm |
| 4 passes | 6.4 cm | 6.4 cm |
| 6 passes | 9.4 cm | 9.3 cm |

Across a 9 by 9 grid over the dent the two differed by 1 to 2 mm on average and 9 mm at worst. Two things made it fail
before it worked: the brush's ring under a pointer left on the dent (park the pointer before a capture), and a mist
range so narrow that the front of the sphere went white (the calibration has to stay inside the gray range).

## What this changes in the plan

- **The screen is enough to measure.** Outline and depth both came from captures. The read-only bridge is not needed
  for measuring; it is still the way to locate a named point on a head from any view, to follow landmarks, and to check
  for folds. It can come after the skill.
- **The local loop is the gain, more than bulk strokes.** 82 calls took 37 s; the same 14 measure-and-correct rounds
  with a model deciding each would take minutes. `measure_capture` (the 60-line `eye.py` here is its prototype) and a
  check that can stop a batch on a number (C3, C8) matter most; `mouse_strokes` (C1) cuts the call count further.
- **Strokes repeat.** Two screen-eye runs ended at the same error (2.0 cm, 6 mm), and the fixture-eye run matched
  them stroke for stroke for its first ten rounds, so a recorded sculpt should replay. Not yet tried with `export_steps`.

## What it does not show

- A face. One bump on a sphere with a profile target is the easy case: one view to stroke in, one to measure in.
- Grab on a real feature, Smooth, pressure, or strokes from a three-quarter view.
- The views set through the interface. Flat shading, the Mist pass and the reset between trials were set through the
  fixture; the brush, its size and strength, the views and every stroke went through the interface.
- A perspective view. Everything was orthographic, where a metre is the same number of pixels everywhere.
- The brush picker by name: "Crease" picked Crease Polish, and "Clay Strips" is cut to "Clay St..." under its
  thumbnail (the second is fixed in the harness; the first needs the picker read more carefully).
- Working beside a person. The runs had no waits; the person was not using the machine at those moments.

## Files

- The harness: `skills/blender-sculpt/scripts/` (`lib.mjs`, `sculpt.mjs`, `eye.py`, `fixture.py`, `launch.sh`).
- The test scripts and their numbers: `2026-11-22-blender-sculpting-plan-inputs/` (`sphere-test/`, `card_*.json`,
  `nose_*.json`, `depth_eye.json`), with the first run's harness as `first-run-harness.tar.gz`.
