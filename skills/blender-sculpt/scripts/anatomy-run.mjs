// Sculpt a head to the anatomical atlas, through the server's tools, and score it with the survey's instruments.
//   node anatomy-run.mjs setup            the scene, the view's mapping, two depth calibrations, the atlas's outlines
//   node anatomy-run.mjs typed            six primitives by typed transforms, joined (the masses a keyboard does exactly)
//   node anatomy-run.mjs outline [json]   Grab strokes until the front and side outlines match the atlas's
//   node anatomy-run.mjs depth front|right <brush px> <smooth px> <tolerance m> [rounds]   strokes until the depth field matches
//   node anatomy-run.mjs score [name]     export the mesh (read-back), run calipers and tape, distance to the atlas
//   node anatomy-run.mjs look [name]      shaded captures beside the atlas
//   node anatomy-run.mjs remap <map> <front|right> [u0 u1 v0 v1]   box-zoom onto a part (atlas mm), or frame the head; read the new mapping, calibrate depth
// SCULPT_WORK is the folder Blender's fixture watches. The fixture sets scenes up and reads results back; every change
// to the sculpt after `typed` is a mouse stroke.
import { init, call, steps, sleep, done, body, q, view, shot, win } from './lib.mjs'
import { setBrush, setSize, setStrength, flat, mistOn } from './sculpt.mjs'
import { atlas, VIEWS, turned, depthMap, castDepth, maskOf, shadeOf, writePng, meshSamples, measureHead, scoreHead, distanceReport } from './atlas.mjs'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'

const W = process.env.SCULPT_WORK, stage = process.argv[2], SEX = process.env.ATLAS_SEX ?? 'men'
// MAP names another mapping of the same scene: a zoomed view made with `remap` (anat_map_<name>.json)
const MAP = `${W}/${process.env.MAP ?? 'anat_map.json'}`
const head = atlas(SEX), L = head.landmarks
const M = fs.existsSync(MAP) ? JSON.parse(fs.readFileSync(MAP, 'utf8')) : null
await init()
const t0 = Date.now(), log = []
const note = row => { log.push({ at_s: +((Date.now() - t0) / 1000).toFixed(1), ...row }); console.log(JSON.stringify(log.at(-1))) }
const finish = async () => { if (log.length) fs.appendFileSync(`${W}/anat_log.jsonl`, log.map(row => JSON.stringify({ stage, ...row })).join('\n') + '\n'); console.log('stage seconds', ((Date.now() - t0) / 1000).toFixed(1)); await done() }

// atlas millimetres <-> Blender metres <-> window points
// The head stands back from the origin by oy, so its nose is inside the range the depth view resolves.
const toB = (x, y, z) => [x * M.S, y * M.S + M.oy, z * M.S + M.oz]
const sx = (u, name = 'front') => M.C[0] + M.K * (M.S * u + (name === 'right' ? M.oy : 0)), sy = z => M.C[1] - M.K * (M.S * z + M.oz)   // u is x in the front view, y in the right view
const k = () => M.K * M.S   // window points per millimetre
const key = text => ({ tool: 'key', args: { text } }), type = text => ({ tool: 'type', args: { text } }), wait = s => ({ tool: 'wait', args: { duration: s } })
const hover = () => ({ tool: 'mouse_move', args: { coordinate: M.centre } }), parkStep = () => [{ tool: 'mouse_move', args: { coordinate: M.park } }, wait(0.2)]
const viewKey = name => [hover(), key(name === 'front' ? 'numpad1' : 'numpad3'), wait(0.35)]
const target = name => ({ image: `${W}/anat_${SEX}_${name}.png`, place: [k() * M.maskStep, sx(M.u0[name] - M.maskStep / 2, name), sy(head.bounds.z[1] + M.maskStep / 2)] })
const compare = async name => { await steps([...viewKey(name), ...parkStep()]); const m = body(await call('measure_capture', { mode: 'compare', rays: 72, origin: [sx(0, name), sy(10)], target: target(name) })); return { overlap: m.target.overlap, max: m.gaps.max, rms: m.gaps.rms, max_mm: +(m.gaps.max / k()).toFixed(1), rms_mm: +(m.gaps.rms / k()).toFixed(1) } }

if (stage === 'setup') {
  if (process.env.SPLASH) { await call('click', { coordinate: [win.bounds.x + 699, win.bounds.y + 693] }); await sleep(900) }
  await q(`import bpy
if bpy.context.object and bpy.context.object.mode != 'OBJECT': bpy.ops.object.mode_set(mode='OBJECT')
for o in list(bpy.data.objects): bpy.data.objects.remove(o, do_unlink=True)
bpy.ops.mesh.primitive_uv_sphere_add(radius=1, segments=64, ring_count=32, location=(0,0,0)); bpy.ops.object.shade_smooth()
bpy.context.view_layer.objects.active.name="ball"
sp=ctx()["area"].spaces.active; sp.overlay.show_overlays=False; sp.show_gizmo=False
bpy.context.preferences.view.show_splash=False; bpy.context.preferences.edit.undo_steps=256`)
  try { await q(`import bpy\nctx()["area"].spaces.active.show_region_asset_shelf=False`) } catch { /* not in this mode */ }
  await flat()
  const v = await view(), reg = v.region
  const centre = [reg.x + reg.width / 2, reg.y + reg.height / 2], park = [reg.x + reg.width - 30, reg.y + reg.height - 30]
  await steps([{ tool: 'mouse_move', args: { coordinate: park } }, key('escape'), wait(0.3), { tool: 'mouse_move', args: { coordinate: centre } }, key('numpad1'), wait(0.4), { tool: 'mouse_move', args: { coordinate: park } }, wait(0.3)])
  let o = body(await call('measure_capture', {}))
  if (o.shape.circle.radius > 175 || o.shape.circle.radius < 150 || Math.abs(o.shape.circle.centre[1] - (reg.y - win.bounds.y) - 45 - o.shape.circle.radius) > 30) {
    // a fresh view: frame the sphere, zoom out a notch at a time (wheel down; before 8.0 this was "up", which scrolled down on macOS) until a metre is at most 175 points, then pan its top to 45 points under the viewport's top
    await steps([{ tool: 'mouse_move', args: { coordinate: centre } }, key('home'), wait(0.5), { tool: 'mouse_move', args: { coordinate: park } }, wait(0.3)])
    o = body(await call('measure_capture', {}))
    for (let n = 0; n < 16 && o.shape.circle.radius > 175; n++) {
      await steps([{ tool: 'scroll', args: { coordinate: centre, direction: 'down', amount: 1 } }, wait(0.4), { tool: 'mouse_move', args: { coordinate: park } }, wait(0.3)])
      o = body(await call('measure_capture', {}))
    }
    const dy = Math.round((reg.y - win.bounds.y) + 45 + o.shape.circle.radius - o.shape.circle.centre[1])
    await steps([{ tool: 'mouse_move', args: { coordinate: centre } }, { tool: 'mouse_drag', args: { path: [centre, [centre[0], centre[1] + dy]], button: 'middle', modifiers: ['shift'], steps: 12 } }, wait(0.4), { tool: 'mouse_move', args: { coordinate: park } }, wait(0.3)])
    o = body(await call('measure_capture', {}))
  }
  const C = o.shape.circle.centre, K = o.shape.circle.radius, top = reg.y - win.bounds.y, bottom = top + reg.height
  // the head fits between the tool header (which is drawn over the top 52 points of the viewport) and the bottom:
  // the vertex sits 62 points under the viewport's top, the base of the neck 12 points above its bottom
  const span = head.bounds.z[1] - 4 - head.bounds.z[0], S = +(((bottom - top - 74) / K) / span).toFixed(5), oz = +((C[1] - top - 62) / K - S * (head.bounds.z[1] - 4)).toFixed(4)
  const map = { C, K, S, oz, screen_origin: o.screen_origin, region: reg, park, centre, maskStep: 0.5, u0: { front: -130, right: -130 } }
  // depth calibration on a sphere that reaches as far forward as the nose does, in each view
  const R = +(Math.max(-head.bounds.y[0], 100) * S + 0.12).toFixed(3)
  await q(`import bpy
bpy.data.objects["ball"].hide_set(True)
bpy.ops.mesh.primitive_uv_sphere_add(radius=${R}, segments=128, ring_count=64, location=(0,0,0)); bpy.ops.object.shade_smooth(); bpy.context.view_layer.objects.active.name="calball"`)
  map.tables = {}; map.mist = [Number(process.argv[3] ?? 0), Number(process.argv[4] ?? 2.4)]
  for (const name of ['front', 'right']) {
    await steps([{ tool: 'mouse_move', args: { coordinate: centre } }, key(name === 'front' ? 'numpad1' : 'numpad3'), wait(0.4), { tool: 'mouse_move', args: { coordinate: park } }, wait(0.3)])
    await mistOn(...map.mist)
    // two rows: the sphere at the origin, then set back 0.9 m, so the table also covers what is further from the viewer
    const table = []
    for (const back of [0, 0.9]) {
      if (back) { await q(`import bpy\nbpy.data.objects["calball"].location=${name === 'front' ? `(0,${back},0)` : `(${-back},0,0)`}`); await sleep(900) }
      const row = body(await call('measure_capture', { mode: 'depth', grid: { x0: C[0] - 0.96 * R * K, y0: C[1], x1: C[0], y1: C[1], step: 0.02 * K } }))
      row.values[0].forEach((grey, i) => { const x = -0.96 * R + i * 0.02; if (grey !== null && grey > 3 && grey < 251) table.push([grey, +(Math.sqrt(Math.max(0, R * R - x * x)) - back).toFixed(4)]) })
    }
    await q(`import bpy\nbpy.data.objects["calball"].location=(0,0,0)`)
    table.sort((p1, p2) => p1[1] - p2[1])
    // keep the part where grey rises with depth
    const rising = []
    for (const pair of table) if (!rising.length || pair[0] > rising.at(-1)[0] + 0.05) rising.push(pair)
    map.tables[name] = rising
    console.log(name, 'table', rising.length, 'of', table.length, JSON.stringify([rising[0], rising[Math.floor(rising.length / 2)], rising.at(-1)]))
    await flat()
  }
  await q(`import bpy
bpy.data.objects.remove(bpy.data.objects["calball"], do_unlink=True)
b=bpy.data.objects["ball"]; b.hide_set(False); bpy.context.view_layer.objects.active=b; b.select_set(True)`)
  await steps([{ tool: 'mouse_move', args: { coordinate: centre } }, key('numpad1'), wait(0.3)])
  // how far back the head stands: its nose 0.05 m inside the nearest depth the view resolves
  const nearest = Math.min(map.tables.front.at(-1)[1], map.tables.right.at(-1)[1])
  map.oy = +Math.max(0, -head.bounds.y[0] * S - 0.1 - (nearest - 0.05)).toFixed(3)
  fs.writeFileSync(MAP, JSON.stringify(map))
  // the atlas's outlines, as white-on-black masks at half a millimetre
  for (const name of ['front', 'right']) {
    const file = `${W}/anat_${SEX}_${name}.png`
    if (fs.existsSync(file)) continue
    const map2 = depthMap(head.F, VIEWS[name], { u0: -130, u1: 130, v0: head.bounds.z[0], v1: head.bounds.z[1], step: 0.5 })
    writePng(file, map2.cols, map2.rows, maskOf(map2))
  }
  console.log('map', JSON.stringify({ C, K, S, oz, oy: map.oy, R, nearest, pt_per_mm: +(K * S).toFixed(3) }))
}

if (stage === 'typed') {
  // The atlas lists each of its additive forms as an ellipsoid a keyboard can make (a centre, three radii, at most two
  // rotations). `typed few` types the six masses only (braincase, face, neck, nose ball, ears); the default types all.
  const s = M.S
  const few = process.argv[3] === 'few'
  const zSn = L.subnasale[2]
  const parts = (few
    ? [...head.prims.filter(prim => ['braincase', 'face', 'neck', 'ear L', 'ear R'].includes(prim.name)), { name: 'nose', c: [0, L.pronasale[1] + 18.5, zSn + 8], r: [15, 19, 13], rot: [] }]
    : head.prims).map((prim, index) => ({ ...prim, kind: index === 0 ? null : prim.kind ?? 'UV Sphere' }))
  await q(`import bpy\nif bpy.context.object and bpy.context.object.mode != 'OBJECT': bpy.ops.object.mode_set(mode='OBJECT')\nbpy.ops.object.select_all(action='DESELECT')\no=bpy.data.objects["ball"]; o.select_set(True); bpy.context.view_layer.objects.active=o`)
  const typed = (op, axis, value) => [key(op), key(axis), type(String(+value.toFixed(4))), key('return'), wait(0.15)]
  let ops = 0
  for (const part of parts) {
    // each typed transform is one group of steps; a run_steps batch holds at most 30 steps
    const groups = []
    if (part.kind) groups.push([key('shift+a'), wait(0.5), type(part.kind), wait(0.7), key('return'), wait(0.6)])
    part.r.forEach((radius, i) => groups.push(typed('s', 'xyz'[i], radius * s)))
    for (const [axis, degrees] of part.rot ?? []) groups.push(typed('r', axis, degrees))
    const at = toB(...part.c)
    at.forEach((value, i) => { if (Math.abs(value) > 1e-6) groups.push(typed('g', 'xyz'[i], value)) })
    ops += groups.length - (part.kind ? 1 : 0)
    let batch = [hover()]
    for (const group of groups) { if (batch.length + group.length > 28) { await steps(batch); batch = [hover()] } batch.push(...group) }
    await steps(batch)
  }
  const typedMs = Date.now() - t0
  const read = await q(`import bpy, math\nres["objs"]=[[o.name,[round(v,3) for v in o.location],[round(v,3) for v in o.scale],[round(math.degrees(v),1) for v in o.rotation_euler]] for o in bpy.data.objects]`)
  console.log(JSON.stringify(read.objs))
  await steps([hover(), key('a'), wait(0.2), key('ctrl+j'), wait(0.5)])
  const joined = await q(`import bpy
res["count"]=len(bpy.data.objects)
o=bpy.context.view_layer.objects.active; o.name="ball"
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
o.data.remesh_voxel_size=${process.env.VOXEL ?? (few ? 0.045 : 0.035)}; bpy.ops.object.voxel_remesh(); bpy.ops.object.shade_smooth()
o.use_mesh_mirror_x=True
bpy.ops.object.mode_set(mode='SCULPT'); res["verts"]=len(o.data.vertices)`)
  // Sculpt Mode shows the brush shelf over the bottom of the viewport: it would hide the base of the neck from every measure
  await q(`import bpy\nctx()["area"].spaces.active.show_region_asset_shelf=False`)
  await flat(); await sleep(400)
  note({ primitives: parts.length, typed_transforms: Math.round(ops), typed_s: +(typedMs / 1000).toFixed(1), objects_after_join: joined.count, verts: joined.verts, front: await compare('front'), side: await compare('right') })
}

if (stage === 'outline') {
  console.log('brush', await setBrush('Grab')); await setStrength(0.5)
  for (const [size, tol, cycles] of JSON.parse(process.argv[3] ?? '[[420, 8, 2], [210, 5, 2]]')) {
    await setSize(size)
    for (let cycle = 0; cycle < cycles; cycle++) for (const name of ['front', 'right']) {
      const r = body(await call('stroke_loop', {
        error: 'gaps', tolerance: tol, max_rounds: 4, per_round: 5, min_gap: size * 0.5, max_drag: size * 0.4, inset: 8, undo_key: 'cmd+z', ...(name === 'front' ? { half: 'right' } : {}),
        measure: { rays: 72, origin: [sx(0, name), sy(10)], target: target(name) }, add: { kind: 'drag', gain: 0.45 }, remove: { kind: 'drag', gain: 0.45 },
        before_measure: [...viewKey(name), ...parkStep()],
      }))
      note({ size, cycle, view: name, start: r.start, final: r.final, rounds: r.rounds?.length, strokes: r.strokes, ms: r.ms, stopped: r.stopped ?? r.error ?? null })
    }
    note({ size, front: await compare('front'), side: await compare('right') })
  }
}

if (stage === 'depth') {
  const name = process.argv[3] ?? 'front', size = Number(process.argv[4] ?? 70), smooth = Number(process.argv[5] ?? 0), tol = Number(process.argv[6] ?? 0.03), rounds = Number(process.argv[7] ?? 10)
  const brush = process.argv[8] ?? 'Draw', strength = Number(process.argv[9] ?? 0.5)
  const tolerance = process.env.TOL_MM ? Number(process.env.TOL_MM) * M.S : tol
  // what one pass of Draw adds, to start from: about a twentieth of the brush's width in the scene at strength 0.5 (the loop corrects it)
  const gain = Number(process.env.GAIN ?? (0.05 * size / M.K * strength / 0.5).toFixed(4))
  const table = M.tables[name], stepMm = Number(process.env.GRID_MM ?? 5), step = stepMm * k()
  // the part of the view worked on, in atlas millimetres: the face from the front (one half: the sculpt is mirrored); the side of the head from the right
  const box = name === 'front' ? { u0: 0, u1: 70, v0: L.menton[2] - 2, v1: L.glabella[2] + 28 } : { u0: -70, u1: 62, v0: L.menton[2] + 8, v1: L.glabella[2] + 40 }
  if (process.env.BOX) Object.assign(box, JSON.parse(process.env.BOX))
  const grid = { x0: sx(box.u0, name), y0: sy(box.v1), x1: sx(box.u1, name), y1: sy(box.v0), step }
  const cols = Math.floor((grid.x1 - grid.x0) / step + 1e-6) + 1, rows = Math.floor((grid.y1 - grid.y0) / step + 1e-6) + 1
  const want = (i, j) => { const u = box.u0 + i * stepMm, v = box.v1 - j * stepMm; const t = castDepth(head.F, VIEWS[name], u, v); return t === null ? null : t }
  const raw = Array.from({ length: rows }, (_, j) => Array.from({ length: cols }, (_, i) => want(i, j)))
  // leave out cells at the edge of the form (a neighbour misses, or the surface turns away steeply): a depth read there is a guess
  const targetValues = raw.map((row, j) => row.map((value, i) => {
    if (value === null) return null
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const other = raw[j + dj]?.[i + di]; if (other === null) return null; if (other !== undefined && Math.abs(other - value) > stepMm * 2.2) return null }
    const depth = value * M.S - (name === 'front' ? M.oy : 0)
    return depth < table[0][1] + 0.02 || depth > table.at(-1)[1] ? null : +depth.toFixed(4)
  }))
  console.log('grid', cols, 'x', rows, 'cells with a target', targetValues.flat().filter(value => value !== null).length, 'brush', await setBrush(brush)); await setSize(size); await setStrength(strength)
  await steps([...viewKey(name), ...parkStep()]); await mistOn(...M.mist)
  // a long Draw stroke's width at half its height is about 0.86 of the radius, 0.43 of the size (a diameter in 5.3)
  // (docs/reviews/2026-11-26-brush-tests.md); 0.62 overstated it, and stroke_loop now spaces its rows from it
  const footprint = Math.round(size * 0.43)
  const r = body(await call('stroke_loop', {
    error: 'depth', tolerance, max_rounds: rounds, per_round: Number(process.env.PER_ROUND ?? 6), max_passes: 3, undo_key: 'cmd+z', ...(smooth ? { smooth } : {}),
    measure: { grid, scale: table }, target_values: targetValues,
    add: { kind: 'dab', length: 12, gain, footprint }, remove: { kind: 'dab', length: 12, gain, footprint, modifiers: ['ctrl'] },
    before_measure: parkStep(),
  }))
  await flat()
  note({ view: name, map: process.env.MAP ?? 'home', brush, size, size_mm: +(size / k()).toFixed(1), smooth, tol_mm: +(tolerance / M.S).toFixed(2), start_mm: r.start && { max: +(r.start.max / M.S).toFixed(1), rms: +(r.start.rms / M.S).toFixed(2) }, final_mm: r.final && { max: +(r.final.max / M.S).toFixed(1), rms: +(r.final.rms / M.S).toFixed(2) },
    rounds: r.rounds?.length, strokes: r.strokes, ms: r.ms, undone: (r.rounds ?? []).filter(x => x.undone).length, converged: r.converged ?? false, stopped: r.stopped ?? r.error ?? r.message ?? null })
  if (r.worst) console.log('worst', JSON.stringify(r.worst.map(w => ({ mm: [+((w.at[0] - sx(0, name)) / k()).toFixed(0), +(((M.C[1] - w.at[1]) / M.K - M.oz) / M.S).toFixed(0)], off_mm: +(w.error / M.S).toFixed(1) }))))
}

if (stage === 'score') {
  const name = process.argv[3] ?? 'score'
  const out = await q(`import bpy, numpy as np
o=bpy.data.objects["ball"]; me=o.data
me.calc_loop_triangles()
v=np.empty(len(me.vertices)*3, dtype=np.float32); me.vertices.foreach_get('co', v)
t=np.empty(len(me.loop_triangles)*3, dtype=np.int32); me.loop_triangles.foreach_get('vertices', t)
v.tofile(r"${W}/anat_verts.bin"); t.tofile(r"${W}/anat_tris.bin"); res["verts"]=len(me.vertices); res["tris"]=len(me.loop_triangles)`)
  const vb = fs.readFileSync(`${W}/anat_verts.bin`), tb = fs.readFileSync(`${W}/anat_tris.bin`)
  const verts = new Float32Array(vb.buffer, vb.byteOffset, vb.length / 4), tris = new Int32Array(tb.buffer, tb.byteOffset, tb.length / 4)
  const mm = Float32Array.from(verts, (value, i) => i % 3 === 2 ? (value - M.oz) / M.S : i % 3 === 1 ? (value - M.oy) / M.S : value / M.S)
  const samples = meshSamples(mm, tris, 1), cloud = samples.points, measured = measureHead(cloud, L), card = scoreHead(measured, SEX), far = distanceReport(cloud, head, samples.normals)
  console.log(`verts ${out.verts}, sample points ${cloud.length / 3}`)
  console.log('dimension'.padEnd(26), 'survey'.padStart(7), 'sculpt'.padStart(7), 'off mm'.padStart(7), 'SD'.padStart(6))
  for (const row of card.rows) console.log(row.name.padEnd(26), String(row.mean).padStart(7), String(row.value ?? '-').padStart(7), String(row.off ?? '').padStart(7), String(row.z ?? '').padStart(6))
  console.log(`within 0.5 SD: ${card.within_half_sd} of ${card.measured}; within 1 SD: ${card.within_1_sd}; mean |SD| ${card.mean_abs_z}; profile landmarks found ${card.features_present} of 10${card.features_missing.length ? ', missing ' + card.features_missing.join(', ') : ''}`)
  console.log('against the atlas:', JSON.stringify(far.all))
  for (const [part, row] of Object.entries(far.parts)) console.log('  ', part.padEnd(20), `mean ${row.mean_mm} mm`.padEnd(15), `bias ${row.bias_mm}`.padEnd(12), `95% ${row.p95_mm}`.padEnd(11), `facing ${row.facing_deg} deg`)
  fs.writeFileSync(`${W}/anat_${name}.json`, JSON.stringify({ sex: SEX, verts: out.verts, card, distance: far, extra: measured.extra, profile: measured.profile }, null, 1))
  note({ score: name, verts: out.verts, within_half_sd: card.within_half_sd, within_1_sd: card.within_1_sd, measured: card.measured, mean_abs_z: card.mean_abs_z, landmarks: card.features_present, mean_mm: far.all.mean_mm, p95_mm: far.all.p95_mm, facing_deg: far.all.facing_deg })
}

if (stage === 'smooth') {
  const name = process.argv[3] ?? 'front', size = Number(process.argv[4] ?? 80), strength = Number(process.argv[5] ?? 0.4), passes = Number(process.argv[6] ?? 1)
  const box = name === 'front' ? { u0: 0, u1: 66, v0: L.menton[2] - 2, v1: L.glabella[2] + 28 } : { u0: -75, u1: 100, v0: L.menton[2] - 20, v1: head.params.vertexHeight - 12 }
  if (process.env.BOX) Object.assign(box, JSON.parse(process.env.BOX))
  console.log('brush', await setBrush('Smooth')); await setSize(size); await setStrength(strength)
  await steps([...viewKey(name), ...parkStep()])
  const rect = [Math.round(M.screen_origin.x + sx(box.u0, name)), Math.round(M.screen_origin.y + sy(box.v1)), Math.round((box.u1 - box.u0) * k()), Math.round((box.v1 - box.v0) * k())]   // screen points
  const list = []
  for (let n = 0; n < passes; n++) list.push({ hatch: { rect, gap: Math.round(size * 0.45), ...(n % 2 ? { angle: 90 } : {}) } })
  const r = body(await call('mouse_strokes', { strokes: list }))
  note({ smooth: name, size, strength, passes, strokes: r.ran ?? r.strokes ?? null, rect })
}

if (stage === 'load') {
  // back to a checkpoint (the file load ends the fixture's call before it can answer, so a timeout here is expected)
  try { await q(`import bpy\nbpy.ops.wm.open_mainfile(filepath=r"${W}/anat_${process.argv[3] ?? 'checkpoint'}.blend")`) } catch { /* expected */ }
  await sleep(2500); await init(); await flat()
  console.log('loaded', JSON.stringify(await q(`import bpy\no=bpy.data.objects["ball"]; res["verts"]=len(o.data.vertices); res["mode"]=o.mode`)))
}

if (stage === 'remap') {
  // The screen alone no longer says where a point of the head is once the view has moved. The mapping is read through
  // the fixture here (a host reads it with the bridge's blender_view); S, oz and oy stay, they say where the head stands.
  const mapName = process.argv[3] ?? 'home', name = process.argv[4] ?? 'front', box = process.argv.length >= 9 ? process.argv.slice(5, 9).map(Number) : null
  const reg = (await view()).region, so = M.screen_origin
  const centre = [reg.x + reg.width / 2, reg.y + reg.height / 2], park = [reg.x + reg.width - 30, reg.y + reg.height - 30]
  const world = (u, v, t) => name === 'front' ? [u * M.S, -t * M.S + M.oy, v * M.S + M.oz] : [t * M.S, u * M.S + M.oy, v * M.S + M.oz]
  const read = async () => { const p = await view(name === 'front' ? [[0, 0, 0], [1, 0, 0]] : [[0, 0, 0], [0, 1, 0]]); return { K: p.pts[1][0] - p.pts[0][0], C: [p.pts[0][0] - so.x, p.pts[0][1] - so.y], persp: p.persp } }
  const numpad = name === 'front' ? 'numpad1' : 'numpad3'
  await flat()
  await steps([{ tool: 'mouse_move', args: { coordinate: centre } }, key(numpad), wait(0.4), key('home'), wait(0.6)])
  let now
  if (box) {
    // Shift+B, then a box drawn around the part: Blender zooms the view to it. A tenth more at the top, for the tool header.
    const [u0, u1, v0, v1] = box, t = castDepth(head.F, VIEWS[name], (u0 + u1) / 2, (v0 + v1) / 2) ?? 0
    const corners = (await view([world(u0, v1 + (v1 - v0) * 0.1, t), world(u1, v0, t)])).pts.map(point => point.map(Math.round))
    await steps([{ tool: 'mouse_move', args: { coordinate: centre } }, key('shift+b'), wait(0.3), { tool: 'mouse_drag', args: { path: corners, button: 'left', steps: 10 } }, wait(0.8), { tool: 'mouse_move', args: { coordinate: park } }, wait(0.3)])
    now = await read()
  } else {
    // the whole head, between the tool header and the bottom of the viewport: zoom out a notch at a time, then pan
    now = await read()
    const top = reg.y - so.y + 60, bottom = reg.y - so.y + reg.height - 10
    const edge = m => [m.C[1] - m.K * (M.S * (head.bounds.z[1] - 4) + M.oz), m.C[1] - m.K * (M.S * head.bounds.z[0] + M.oz)]
    for (let n = 0; n < 8 && edge(now)[1] - edge(now)[0] > bottom - top; n++) { await steps([{ tool: 'scroll', args: { coordinate: centre, direction: 'down', amount: 1 } }, wait(0.4)]); now = await read() }
    const dy = Math.round(top - edge(now)[0])
    if (Math.abs(dy) > 3) { await steps([{ tool: 'mouse_move', args: { coordinate: centre } }, { tool: 'mouse_drag', args: { path: [centre, [centre[0], centre[1] + dy]], button: 'middle', modifiers: ['shift'], steps: 12 } }, wait(0.4)]); now = await read() }
    await steps([{ tool: 'mouse_move', args: { coordinate: park } }, wait(0.3)])
  }
  const map = { ...M, C: now.C, K: now.K, region: reg, park, centre, view: name, ...(box ? { box } : {}), tables: box ? {} : { ...M.tables } }
  // depth calibration in this view: a sphere of known size, set at the depths the part spans (the head is hidden meanwhile)
  let lo = Infinity, hi = -Infinity
  const [u0, u1, v0, v1] = box ?? [name === 'front' ? -75 : -118, name === 'front' ? 75 : 100, head.bounds.z[0], head.bounds.z[1]]
  for (let j = 0; j <= 12; j++) for (let i = 0; i <= 12; i++) { const t = castDepth(head.F, VIEWS[name], u0 + (u1 - u0) * i / 12, v0 + (v1 - v0) * j / 12); if (t !== null) { const d = t * M.S - (name === 'front' ? M.oy : 0); lo = Math.min(lo, d); hi = Math.max(hi, d) } }
  lo = Math.max(lo, hi - 1.6) - 0.06; hi += 0.06
  const cw = [centre[0] - so.x, centre[1] - so.y + 20], R = +Math.min(1.9, 0.3 * reg.height / now.K).toFixed(4)
  const along = (cw[0] - now.C[0]) / now.K, zc = (now.C[1] - cw[1]) / now.K
  const fronts = []; for (let f = hi; fronts.length < 10; f -= 0.6 * R) { fronts.push(f); if (f - 0.69 * R <= lo) break }
  await q(`import bpy
h=bpy.data.objects["ball"]; bpy.ops.object.mode_set(mode='OBJECT'); h.hide_set(True)
bpy.ops.mesh.primitive_uv_sphere_add(radius=${R}, segments=128, ring_count=64, location=(0,0,0)); bpy.ops.object.shade_smooth(); bpy.context.view_layer.objects.active.name="calball"`)
  // The mist view's range is measured from the view's own distance, which changes with every zoom. Find it here:
  // with the sphere's front at the nearest depth wanted, raise the mist's start until that front turns white (the
  // start has reached it), by bisection. Then the range starts just short of it and runs as deep as the part does.
  const place = front => q(`import bpy\nbpy.data.objects["calball"].location=${name === 'front' ? `(${along},${-(front - R)},${zc})` : `(${front - R},${along},${zc})`}`)
  const greyAt = async (start, depth) => { await mistOn(start, depth); const cell = body(await call('measure_capture', { mode: 'depth', grid: { x0: cw[0], y0: cw[1], x1: cw[0], y1: cw[1], step: 4 } })); return cell.values[0][0] }
  await place(hi)
  let below = 0, above = 80, probes = 0
  if ((await greyAt(0, 0.4)) >= 250) above = 0   // already white with no start: the part is nearer than the view's own plane
  else for (; probes < 11; probes++) { const mid = (below + above) / 2; if ((await greyAt(mid, 0.4)) >= 250) above = mid; else below = mid }
  map.mist = [+Math.max(0, above - 0.04).toFixed(3), +((hi - lo) * 1.1 + 0.1).toFixed(3)]
  await mistOn(...map.mist)
  const table = [], stepPx = Math.max(3, 0.95 * R * now.K / 48)
  for (const f of fronts) {
    await place(f); await sleep(900)
    const d0 = f - R, row = body(await call('measure_capture', { mode: 'depth', grid: { x0: cw[0] - 0.95 * R * now.K, y0: cw[1], x1: cw[0], y1: cw[1], step: stepPx } }))
    row.values[0].forEach((grey, i) => { const off = -0.95 * R + i * stepPx / now.K; if (grey !== null && grey > 3 && grey < 251) table.push([grey, +(d0 + Math.sqrt(Math.max(0, R * R - off * off))).toFixed(4)]) })
  }
  await flat()
  await q(`import bpy
bpy.data.objects.remove(bpy.data.objects["calball"], do_unlink=True)
h=bpy.data.objects["ball"]; h.hide_set(False); bpy.context.view_layer.objects.active=h; h.select_set(True); bpy.ops.object.mode_set(mode='SCULPT')`)
  table.sort((p1, p2) => p1[1] - p2[1])
  const rising = []; for (const pair of table) if (!rising.length || pair[0] > rising.at(-1)[0] + 0.05) rising.push(pair)
  map.tables[name] = rising
  fs.writeFileSync(`${W}/${mapName === 'home' ? 'anat_map.json' : `anat_map_${mapName}.json`}`, JSON.stringify(map))
  note({ remap: mapName, view: name, persp: now.persp, K: +now.K.toFixed(1), pt_per_mm: +(now.K * M.S).toFixed(2), C: now.C.map(Math.round), sphere_R: R, spheres: fronts.length, depth_wanted: [+lo.toFixed(2), +hi.toFixed(2)], mist: map.mist, probes, table: [rising.length, rising[0], rising.at(-1)] })
}

if (stage === 'save') {
  const out = await q(`import bpy\nbpy.ops.wm.save_as_mainfile(filepath=r"${W}/anat_${process.argv[3] ?? 'checkpoint'}.blend", copy=True)\nres["saved"]=True`)
  console.log('saved', JSON.stringify(out))
}

if (stage === 'look') {
  const name = process.argv[3] ?? 'look'
  await q(`import bpy\nsh=ctx()["area"].spaces.active.shading; sh.type='SOLID'; sh.light='STUDIO'; sh.color_type='MATERIAL'; sh.background_type='THEME'`)
  const files = []
  for (const [tag, keys] of [['front', ['numpad1']], ['quarter', ['numpad1', 'numpad4', 'numpad4', 'numpad4']], ['right', ['numpad3']]]) {
    await steps([hover(), ...keys.map(key), wait(0.4), ...parkStep(), wait(0.2)])
    files.push((await shot(`${name}_${tag}`, { width: win.bounds.width })).file)
  }
  await steps([hover(), key('numpad1'), wait(0.3)])
  await flat()
  // the atlas from the same three directions, at the scale of the captures
  const atlasFiles = []
  for (const [tag, v] of [['front', VIEWS.front], ['quarter', turned(45)], ['right', VIEWS.right]]) {
    const file = `${W}/anat_${SEX}_shade_${tag}.png`
    if (!fs.existsSync(file)) { const map = depthMap(head.F, v, { u0: -130, u1: 130, v0: head.bounds.z[0], v1: head.bounds.z[1], step: 0.5 }); writePng(file, map.cols, map.rows, shadeOf(map)) }
    atlasFiles.push(file)
  }
  const crop = [Math.round(sx(-130)), Math.round(sy(head.bounds.z[1])), Math.round(260 * k()), Math.round((head.bounds.z[1] - head.bounds.z[0]) * k())]
  execFileSync('python3', ['-I', '-c', `
import sys
from PIL import Image, ImageDraw
out, crop = sys.argv[1], [int(v) for v in sys.argv[2].split(',')]
ours = [Image.open(f).convert('RGB').crop((crop[0], crop[1], crop[0] + crop[2], crop[1] + crop[3])) for f in sys.argv[3:6]]
atlas = [Image.open(f).convert('RGB').resize((crop[2], crop[3])) for f in sys.argv[6:9]]
w, h = crop[2], crop[3]
sheet = Image.new('RGB', (w * 3, h * 2 + 48), (24, 24, 24)); d = ImageDraw.Draw(sheet)
for i, im in enumerate(atlas): sheet.paste(im, (i * w, 24))
for i, im in enumerate(ours): sheet.paste(im, (i * w, h + 48))
d.text((8, 6), 'The atlas (built to the survey means)', fill=(140, 220, 255)); d.text((8, h + 30), 'The sculpt', fill=(255, 255, 255))
sheet.save(out, quality=90)`, `${W}/anat_${name}.jpg`, crop.join(','), ...files, ...atlasFiles])
  console.log('wrote', `${W}/anat_${name}.jpg`)
}
await finish()
