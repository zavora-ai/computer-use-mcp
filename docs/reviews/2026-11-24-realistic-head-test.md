# A second subject: the realistic head, first seven minutes

2026-11-23 and 24, Blender 5.3.0 on macOS 26.2. The tutorial is CG Boost's "Sculpt a Realistic Head in Blender" (Jim
Morren, 54:13; he works in Blender 3.6). The test covers what he does from 3:19 to 8:16: block out the head and neck
from a sphere, then the face shapes. There are no drawings, so the targets are his own frames: the head's outline from
the side (8:04) and the front (8:26). Everything went through the server's stroke tools (`stroke_loop`,
`measure_capture`, `mouse_strokes`) and typed keys; the view was set and measured from the screen. The fixture set the
scene up, applied the scale and remeshed after the join, showed the depth view and a calibration sphere, and made no
stroke.

![The teacher's blockout above, ours below](2026-11-24-realistic-head-test.jpg)

## Result

A head on a neck with a brow, eye sockets, a nose, a mouth area and a chin, in 82 strokes and about 75 seconds of work,
against about five minutes of his video for the same stages. The outlines overlap his by 95.2% (front) and 97.8%
(side). It took four tries to get there, and the first two failed outright.

| Try | Start | Outline stage | Surface |
|---|---|---|---|
| 1 | a sphere | Grab at the outline, 230 then 140 px; 93% and 97% overlap in 2 minutes | mangled: a flap round the jaw, hollows |
| 2 | a sphere | Grab at 900 px, as large as his against the head | the whole mesh grew past the viewport |
| 3 | typed skull and neck | Grab 260 then 180 px; 96% and 98% | a head on a neck, with a horn on the skull and a crater at the nose |
| 4 | typed skull and neck | Grab 260 px only, against a corrected side target; 95% and 98% | sound |

| Stage of try 4 | How | Strokes | Time |
|---|---|---|---|
| Skull and neck | two spheres scaled and moved by typed values, joined (22 keys) | 0 | 10 s |
| Outline | `stroke_loop`, gaps, front and side in turn, Grab 260 px | 37 | 35 s |
| Profile | `stroke_loop`, rows, Draw from the front as wide as the face there | 6 | 13 s |
| Eye sockets | `stroke_loop`, depth with a footprint, a 14 cm dent as the target | 39 | 17 s |

## What it teaches

1. **Type the proportions first.** From a sphere the neck is a two-metre pull, and pulling an outline's edge that far
   makes sheets, not volume. Read off his silhouettes, the skull and neck are two scaled spheres: ten seconds of typed
   keys gave 90% and 83% overlap, and the loop then had only small corrections to make. This departs from the
   teacher, who pulls the neck out of the sphere with a brush four times the head's size.
2. **The loop has no model for a brush larger than the object.** With one, a drag moves everything; the loop kept
   correcting single rays and the mesh walked off. It now stops when the error drifts well past where it started.
3. **A target taken from a video inherits the video's clutter.** His reference board covered the back of the skull at
   7:40, the mask had a bite there, and the loop faithfully made a horn. A frame where the head was clear fixed it.
4. **The earlier rules held on a new subject.** Big brush only at the outline (the 180 px pass made the crater), the
   profile from the front view, the sockets by depth. And again the shaded look caught every failure while the
   numbers looked fine.
5. **The depth table has to reach as far as the face.** Calibrated on a unit sphere it stopped short of a face that
   comes 1.3 m forward; a 1.6 m sphere shown for a moment covered it.

## What it does not show

- His method. This reaches a similar blockout by another route; it does not copy his pulls.
- Ears, the rounder jaw and wider cheeks of his blockout (the front still differs by up to 41 points at one place), or
  anything after 8:16. The nose is a bar and the sockets are shallow.
- A fold check on the final mesh: the check failed to run as Blender was being closed. The mesh is saved beside the
  scripts (`realhead_final.blend`).
- A fair time comparison: his five minutes include thinking aloud, and ours exclude setting up the view and targets.

Scripts, targets and the run log: `2026-11-22-blender-sculpting-plan-inputs/realistic-head/`.
