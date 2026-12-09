---
name: blender-sculpt
description: Sculpt a local anatomical feature with Blender's native brushes, measured against intended and protected surfaces. Includes a direct desktop route and checked Multires snapshots.
---

# Measured anatomical sculpting

Use the direct Blender skill for the actual gestures. For geometric feedback, enable the read-only Blender add-on and start the server with both `COMPUTER_USE_BLENDER=true` and `COMPUTER_USE_STROKES=true`. Work on a copy of the asset. Record the subject, units, starting mesh, authored geometry and registered reference views.

1. Read `blender_state`. Record its PID, window ID, viewport and context ID. Inspect the effective brush source, size unit, pressure flags, front-faces setting, mask, symmetry and sculpt level. Check texture paint's actual image, UV and material slot before a paint pass. Re-read after changing brush, window, view or mode.
2. Choose the specific feature. Use named vertex groups, or small spheres in **world coordinates** as the editable region. All other vertices on the active mesh are protected. Include the opposite member of a symmetric feature only when you intend to change both. Use a separate globe or an independent neighbouring object as a reference in the post-edit judge.
3. Resolve the feature to screen points with `blender_view` and inspect the visible surface with `blender_locate {surface:"evaluated", at:[...]}`. Start Grab inside the feature. Move the pointer over the viewport before changing views. Use Grab for primary masses and lid arcs, Draw or Clay for buildup, Crease Sharp for a narrow fold, and a small Smooth brush for local blending. Test the response on a comparable surface at the current zoom, mesh density, angle and brush strength. Record normal displacement, footprint and protected excursion. Use front faces only on thin sheets; still measure the other side.
4. Send one stroke with its expected minimum movement, direction if required, and protected tolerance. These are **world units**. A release is followed by a geometric read. A rejected stroke reports the measured excursion. With rollback enabled the server attempts one native undo after measured movement and checks restoration. Stop if restoration is unverified. A cancelled or interrupted gesture can have a partial effect. Inspect before retrying.
5. Inspect the held-out view and score the actual feature. For a lid, check the margin, both canthi and clearance to the globe. For a fish, check body thickness, fin roots and the far flank. Keep an accepted checkpoint before changing resolution or remeshing. Re-register regions and brush gain after a topology change.

```js
const state = (await client.callTool('blender_state', { parts: ['brush', 'geometry'] })).structuredContent
const result = await client.callTool('mouse_strokes', {
  target_window_id: state.window.window_id,
  strokes: [{ path: [start, end], pressure: 0.4 }],
  sculpt_check: {
    pid: state.pid, context_id: state.context_id, viewport: state.viewport.index, window: state.window.index,
    groups: ['Intended'], min_movement: 0.00001, protected_tolerance: 0.000001, rollback: true,
  },
})
if (result.isError) throw new Error(JSON.stringify(result.structuredContent))
```

For a registered height target on macOS, pass `blender_depth: { check, region, rows, columns }` to `stroke_loop` with `error: "depth"`, `target_values` and measured brush gain. The rectangle is in screen points. Heights are world units toward the viewer relative to the object origin. Set untargeted cells to null. The loop remeasures each press. A missing targeted cell, stale context or protected-region violation stops it. Use the calibrated brush pressure on each dab. The numeric target must come from a registered view.

**Multires and Dyntopo.** When Blender exposes a cage or a stale evaluated copy, inspect `positions.current`. For Multires, use the saved-checkpoint route in `scripts/checked-snapshot.mjs`. It reads a disposable working file in background Blender with scripts disabled, at the active sculpt level, and retains the pre-stroke file. The live app still receives the native stroke. The host must save synchronously, bind input to the observed context and verify any undo. Check the reported restoration tolerance. Fixed vertex correspondence requires stable topology. Finish dynamic-topology blockout before running these checks.

The older `brush-tests.mjs`, `anatomy-run.mjs` and `sculpt.mjs` are research harnesses: they set scenes up through `fixture.py`, which runs any Python dropped in a folder inside Blender. They work only from a source checkout with `SCULPT_FIXTURE=1 scripts/launch.sh` (the npm package leaves the fixture out). The checked runtime uses the read-only bridge alone. The paired trials and the independent judge are in `benchmarks/sculpt` (in the package and the checkout).
