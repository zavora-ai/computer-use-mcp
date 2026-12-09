# Reviewing native Blender sculpt edits

These fixtures test whether an agent can make a requested geometric change and preserve neighbouring anatomy. The eyelid fixture has an upper margin around a separate globe. The synthetic fish has opposing flanks. FishSim provides a separate transfer test on a metric animal scan. A prepared mesh supplies the surrounding form in every arm. Record primitive-start work in its own track.

## Run a paired trial

Use Blender 5.3, a built checkout and fresh output directories. The desktop driver starts a separate Blender process, targets its window, edits a copy, logs calls, saves captures and the candidate mesh, and closes that process. It waits for the normal activity guard. Put the checkout's native module on `COMPUTER_USE_NATIVE_PATH` when testing a locally built pen backend.

```sh
npm run build:ts
blender -b -Y --python-exit-code 1 --python benchmarks/sculpt/prepare.py -- eyelid /tmp/lid
node benchmarks/sculpt/native-trial.mjs /tmp/lid/input.blend /tmp/lid-checked eyelid bridge
blender -b -Y --python-exit-code 1 --python benchmarks/sculpt/score.py -- /tmp/lid/judge/reference.blend /tmp/lid/input.blend /tmp/lid-checked/candidate.blend --output /tmp/lid-checked/score.json
```

Replace `eyelid` with `flank` and use fresh paths for the fish. Use `--variant 1` or `2` at preparation for different proportions. For the desktop-only arm, mark the feature on a screenshot of the registered input. Give the normalized window coordinates to the same driver. For example, `... eyelid desktop 0.410,0.507` uses no bridge. The checked arm uses the world feature location and bridge projection. Both receive the same gesture recipe and start mesh. Record the coordinate selection method. These short interventions exercise control and verification. They cannot establish autonomous character creation.

The **artist arm** uses a fresh copy of the input and the same time or stroke budget chosen for the agent. Give the artist the task and registered reference images. Withhold the intact mesh, judge and oblique view until scoring. Save the candidate with the same object names, world registration and topology, and run the same scorer. Record reviewer, subject, starting asset, experience, budget, elapsed time, undo and intervention count. Repeat at least once to estimate artist variability before setting production tolerances.

The scorer reads evaluated geometry, fixes world registration, and uses reference area weights for vertex-correspondence and normal error. It measures the maximum displacement on protected anatomy, includes separate meshes, and computes silhouette overlap on a withheld 96 × 96 oblique projection. For lids it checks canthi, margin segment continuity and unsigned margin-to-globe clearance. For fish it checks the far flank and the centre-section thickness. Each JSON report records all gates. An unchanged input should fail improvement; an intact reference used as a positive control should pass. A low average alone cannot pass a damaged protected surface. Open candidate and reference separately to inspect the visible geometry.

## Real animal and Multires

The downloader reads individual ZIP members by HTTP byte range and also accepts a local V2 archive with `--archive`. Use the metric Borgundfjord series. The fixture constructor fixes orientation with a rigid registration, preserves scale and topology, retains the USDZ checksum, strips texture for the geometry test and introduces a near-flank depression. The source catalogue identifies these as postmortem specimens. A live pose, muscle behaviour and production shading require other evidence. [FishSim V2, NTNU, CC0](https://doi.org/10.18710/OY9QWA)

```sh
python3 benchmarks/sculpt/fishsim.py --member Fishsim/04_USD_Borgundfjord/CW2603MR0002.usdz --output /tmp/CW2603MR0002.usdz
blender -b -Y --python-exit-code 1 --python benchmarks/sculpt/prepare.py -- flank /tmp/scan --fishsim /tmp/CW2603MR0002.usdz
node benchmarks/sculpt/native-trial.mjs /tmp/scan/input.blend /tmp/scan-checked flank bridge
```

Use `--multires` at preparation and `snapshot` in the driver to test a true sculpt subdivision level. Blender can expose the coarse cage in Sculpt Mode. The saved-checkpoint helper synchronizes a disposable working file, makes a recovery copy, reads the high-resolution surface in a separate background Blender, raycasts the start, applies one context-guarded native stroke, saves again and compares every evaluated vertex. The add-on stays read-only. A supplied `rollback` requests native undo after a measured rejection. The helper records the residual and explicit restoration tolerance. Keep the recovery file if it fails. A saved-snapshot round incurs disk and process-start costs. The example Multires controller allows 0.0003 mm protected displacement; the independent fixture judge retains its stricter 0.0001 mm gate. Publish both outcomes.

## Failure injection and calibration

| Driver arm | Expected evidence |
|---|---|
| `loop` | Measured depth in a 3 × 3 region reaches the requested centre-cell height through the normal `stroke_loop` entry point |
| `stale` | Rotate the viewport after projection. The saved context must refuse input with zero strokes run. |
| `collateral` | Shrink the allowed region inside the brush footprint. Displacement outside it must reject the native edit and restoration must be measured. |
| `rollback` | Require an unattainable intended movement. Verify the rejected live edit returned to baseline. |
| `snapshot-rollback` | Repeat the rejection on a Multires file, independently reading the restored subdivision surface |
| `calibrate BRUSH` | Record effective brush, projected scale, hit normal, path, pressure, signed displacement, footprint at half peak, and protected excursion |

For calibration, prepare a `flank` fixture with `--calibrate flat|convex|concave|oblique|thin`, `--brush "Draw"|"Clay"|"Crease Sharp"|"Grab"|"Smooth"`, `--density 64|128` and `--zoom 1|2`. All material and geometry are generated locally. A small ripple gives Smooth something measurable to act on. Compare the measured response before applying an operation on a new feature. A calibrated response applies to its recorded brush, surface, zoom and density.

## Production asset review

Use the **same** setup JSON for the reference and candidate after registration. Define camera positions, focal length, lights, exposure, units and the pose names and frames. Run each file separately. The renderer emits matched clay and material plates under each light plus a JSON review record. These renders do not score photorealism automatically.

```sh
blender -b -Y /tmp/lid-checked/candidate.blend --python-exit-code 1 --python benchmarks/sculpt/render-review.py -- benchmarks/sculpt/eyelid-review.json /tmp/lid-plates
```

| Stage | Evidence for a human | Evidence for an animal |
|---|---|---|
| Neutral geometry | Independent reference, profile, three-quarter view, raking-light close-ups of the lid, lips, ears and nose | Species-matched reference, opposing flanks, dorsal/ventral surfaces, limb and fin attachments |
| Appearance | Matched-camera and exposure close-ups against a named cinematic reference. Review eye moisture, skin response, lips, teeth and groom separately. | Matched lighting and scale against a named production creature. Review scale or fur direction, density, eyes and silhouettes. |
| Deformation | Supply frames for blink, smile, pucker, jaw opening, shoulder and hip motion. Inspect contact, intersections and volume. | Supply gait or swim cycle frames. Inspect paw contact, shoulder and hock motion, spine flexion or fin carriage as applicable. |

Mark unavailable stages as untested. Record what came from the initial mesh, external fitting, imported textures or groom, rig and agent strokes. Epic conforming is an optional human-only downstream step. Compare the conformed mesh to the Blender original and score expression frames separately.

The automated geometry regression runs with `blender -b -Y --factory-startup --python-exit-code 1 --python test/blender-sculpt-geometry.py`. The standard Node tests exercise the server registration and wire path with a loopback bridge. Live smoke tests need a visible desktop.
