# Native Blender sculpting review · 28 November 2026

On macOS with Blender 5.3.0, one native pen stroke reduced the measured shape error on an upper eyelid, a synthetic fish flank and a metric fish scan. All three passed the independent scorer, including its protected-surface check. Screenshot-guided edits also passed on both procedural fixtures. The measured advantage of the bridge in these trials is that it caught a stale view before input and detected damage outside an allowed region after input. These trials are too small to establish an advantage in sculpt quality. [Scored Blender files](2026-11-28-verified-sculpting-inputs/scored-meshes.zip) · [Control and recovery results](2026-11-28-verified-sculpting-inputs/control-results.json)

## What changed in computer use

- `blender_state` reads the active object, viewport, brush settings and their source, masks, symmetry, sculpt subdivision and paint state. Geometry queries identify which surface they read and whether it is current. This matters when Blender displays fine detail that the live API cannot see.
- `mouse_strokes` can check one native stroke against a named region or world-space sphere. It checks the target and context, measures intended and protected movement, and can send a native undo and measure restoration. The add-on reads Blender state. The pen still makes the edit.
- `stroke_loop` can use measured Blender depth and recheck each press. For Multires, a separate helper saves a recovery copy and measures the evaluated subdivision surface in a background Blender process. It costs an extra save and read around a stroke. [Sculpting skill](../../skills/blender-sculpt/SKILL.md) · [Benchmark and artist protocol](../../benchmarks/sculpt/README.md)

## Independent geometry scores

Each row compares the saved mesh against an intact reference at fixed scale and registration. Values are area-weighted RMS distances in the intended region. “Protected” is the largest displacement measured on protected geometry. The scorer also checks normals, local anatomy and the silhouette from a withheld oblique view. The two desktop controls used a marked screenshot coordinate and the same gesture recipe. The checked runs used a registered 3D location. The table gives one scored candidate per arm and subject.

| Subject and input method | Initial RMS (mm) | Final RMS (mm) | Protected (mm) | Judge |
|---|---:|---:|---:|---|
| Upper eyelid, checked pen | 0.26485 | 0.20901 | 0 | [Pass](2026-11-28-verified-sculpting-inputs/scores/lid-checked.json) |
| Upper eyelid, screenshot-guided pen | 0.26485 | 0.20903 | 0 | [Pass](2026-11-28-verified-sculpting-inputs/scores/lid-desktop.json) |
| Synthetic flank, checked pen | 0.88503 | 0.73073 | 0 | [Pass](2026-11-28-verified-sculpting-inputs/scores/flank-checked.json) |
| Synthetic flank, screenshot-guided pen | 0.88503 | 0.73779 | 0 | [Pass](2026-11-28-verified-sculpting-inputs/scores/flank-desktop.json) |
| FishSim specimen CW2603MR0002, checked pen | 2.53602 | 2.07755 | 0 | [Pass](2026-11-28-verified-sculpting-inputs/scores/scan-checked.json) |
| Synthetic flank, Multires checkpoint | 0.86547 | 0.71336 | 0.00013411 | [Fail](2026-11-28-verified-sculpting-inputs/scores/multires-checked.json) |

The checked eyelid’s worst margin-to-globe clearance error fell from 0.281 to 0.177 mm, and both canthi stayed in place. On the scan, centre-section thickness error fell from 9.167 to 5.622 mm. The scan supplies the animal’s anatomy and scale. The pen repaired part of an introduced depression. The untouched lid failed the improvement check, and the intact lid passed with zero error. [Untouched control](2026-11-28-verified-sculpting-inputs/scores/lid-unchanged.json) · [Intact control](2026-11-28-verified-sculpting-inputs/scores/lid-intact.json) · [NTNU FishSim V2, CC0](https://doi.org/10.18710/OY9QWA)

| Starting lid | Checked native stroke | Intact reference |
|---|---|---|
| ![Starting lid, oblique clay view](2026-11-28-verified-sculpting-inputs/lid-start.png) | ![Edited lid, same camera and light](2026-11-28-verified-sculpting-inputs/lid-candidate.png) | ![Intact lid, same camera and light](2026-11-28-verified-sculpting-inputs/lid-reference.png) |

## Failure and recovery

- Rotating the viewport after projection produced `sculpt_context_changed` with zero strokes sent. A separate run let a stroke cross the intended region. The bridge measured 1.177 mm of protected displacement, rejected the edit, and confirmed restoration after native undo.
- The depth loop reached a 0.300 mm target tolerance in one press, reducing the measured centre-cell error from 1.000 to 0.235 mm.
- Live Multires verification refused the unavailable sculpt surface before input. The saved-checkpoint controller accepted a stroke under its example 0.000300 mm tolerance. The independent judge rejected the same saved mesh under its 0.000100 mm tolerance. A forced undo on a separate run also left a measurable residual within the controller tolerance. Exact protected-surface restoration on Multires remains open. [Control and recovery measurements](2026-11-28-verified-sculpting-inputs/control-results.json)

## Reproduce the review

Extract the archive. Each subject directory contains the input, the intact reference in `judge/`, and the candidate files from the table. Use absolute mesh paths when the extracted directory is outside the checkout. The following example assumes extraction into the checkout root.

```sh
blender -b -Y --python-exit-code 1 --python benchmarks/sculpt/score.py -- \
  eyelid/judge/reference.blend eyelid/input.blend eyelid/checked.blend
```

For a blinded artist comparison, give the artist the input and registered reference images under a recorded time or stroke budget. Keep the intact mesh, withheld view and scorer with the reviewer. Collect repeated artist edits before defining production tolerances. The current human fixture contains a lid and globe. Whole-head likeness, realistic skin and groom, expression and body deformation, animal motion, and the artist comparison remain unassessed. Start the next realism trial with a registered complete head, independent subject reference and an artist baseline. [Trial protocol](../../benchmarks/sculpt/README.md) · [Research and production roadmap](../../reports/Realistic%20sculpting%20through%20computer%20use.md)

Code verification on this checkout passed 885 Node tests with two skipped, four background Blender geometry regressions, the TypeScript build and lint. Live pen and checkpoint results above were collected on macOS.
