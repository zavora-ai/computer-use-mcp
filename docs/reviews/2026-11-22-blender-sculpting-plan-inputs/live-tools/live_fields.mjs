// Live check of the field measures (review R1, R3, R4) on a sphere: normals decoded from a normal view, a brush's
// footprint from a depth field before and after one stroke, and a wide dent dug by covering the error with footprints.
import { init, view, done, call, q, sleep, body } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/lib.mjs'
import { setBrush, setSize, setStrength, saveBase, reset, truthDepth, mistOn, flat, normalView } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/sculpt.mjs'
import fs from 'node:fs'
const W = process.env.SCULPT_WORK, out = {}
const note = (name, detail) => { out[name] = detail; console.log(name, JSON.stringify(detail)) }
await init(); const v = await view(); const park = [v.region.x + v.region.width - 30, v.region.y + v.region.height - 30]
const parkStep = [{ tool: 'mouse_move', args: { coordinate: park } }, { tool: 'wait', args: { duration: 0.2 } }]
await reset(); await flat(); await call('run_steps', { steps: parkStep })
const o = body(await call('measure_capture', {}))
const C = o.shape.circle.centre, K = o.shape.circle.radius, S = o.screen_origin

// R1: normals on a unit sphere, against what a sphere's normals are
await normalView()
const g = { x0: C[0] - 0.9 * K, y0: C[1] - 0.9 * K, x1: C[0] + 0.9 * K, y1: C[1] + 0.9 * K, step: 0.06 * K }
const n = body(await call('measure_capture', { mode: 'normals', grid: g }))
const errs = []; let worstRim = 0
n.normals.forEach((row, j) => row.forEach((nn, i) => {
  const x = (g.x0 + i * g.step - C[0]) / K, up = -(g.y0 + j * g.step - C[1]) / K, r2 = x * x + up * up
  if (!nn || r2 > 0.81) return
  const t = [x, up, Math.sqrt(1 - r2)], dot = Math.min(1, nn[0] * t[0] + nn[1] * t[1] + nn[2] * t[2]), a = Math.acos(dot) * 180 / Math.PI
  errs.push({ a, r: Math.sqrt(r2) }); if (r2 > 0.64) worstRim = Math.max(worstRim, a)
}))
const mean = errs.reduce((s, e) => s + e.a, 0) / errs.length
note('normals on a unit sphere (degrees from the true normal)', { cells: errs.length, mean: +mean.toFixed(2), max: +Math.max(...errs.map(e => e.a)).toFixed(2), inner_max: +Math.max(...errs.filter(e => e.r < 0.6).map(e => e.a)).toFixed(2), sample: n.normals[Math.floor(n.normals.length / 2)][Math.floor(n.normals[0].length * 0.75)] })
const smooth = body(await call('measure_capture', { mode: 'surface', grid: g }))
note('surface of the untouched sphere', { roughness: smooth.roughness, turn: smooth.turn, folds: smooth.folds })

// R3: one Draw stroke's footprint, from the depth field before and after
await flat(); console.log('brush', await setBrush('Draw')); await setSize(70); await setStrength(0.5)
await call('run_steps', { steps: parkStep }); await mistOn()
const row = body(await call('measure_capture', { mode: 'depth', grid: { x0: C[0] - 0.85 * K, y0: C[1], x1: C[0], y1: C[1], step: 0.025 * K } }))
// only points on the sphere: a background grey in the table would map everything to it
const table = row.values[0].map((grey, i) => { const x = -0.85 + i * 0.025; return [grey, +Math.sqrt(Math.max(0, 1 - x * x)).toFixed(4)] }).filter(([grey, depth]) => depth > 0.2 && grey < 250)
console.log('table', table.length, JSON.stringify([table[0], table.at(-1)]))
const fg = { x0: C[0] - 0.3 * K, y0: C[1] - 0.3 * K, x1: C[0] + 0.3 * K, y1: C[1] + 0.3 * K, step: 0.02 * K }
await call('measure_capture', { mode: 'depth', grid: fg, scale: table, save_as: 'before' })
await flat()
const at = [S.x + C[0] + 0.1 * K, S.y + C[1] - 0.1 * K]
await call('mouse_strokes', { strokes: [{ path: [[at[0] - 6, at[1]], [at[0] + 6, at[1]]] }] })
await call('run_steps', { steps: parkStep }); await mistOn()
const after = body(await call('measure_capture', { mode: 'depth', grid: fg, scale: table, against: 'before' }))
if (after.clamped) console.log('CLAMPED', after.clamped)
await flat()
// the error is before minus after: a raised dab reads negative
const lift = after.error.map(r => r.map(e => e === null ? 0 : -e))
const peak = Math.max(...lift.flat()); let pj = 0, pi = 0; lift.forEach((r, j) => r.forEach((e, i) => { if (e === peak) { pj = j; pi = i } }))
const halfW = lift[pj].filter(e => e >= peak / 2).length * fg.step, halfH = lift.map(r => r[pi]).filter(e => e >= peak / 2).length * fg.step
const truth1 = await truthDepth([[0.1, 0.1]]); await reset(); const truth0 = await truthDepth([[0.1, 0.1]])
note('one Draw stroke (size 70, strength 0.5): its footprint by the depth view', { height_m: +peak.toFixed(4), mesh_m: +(truth1[0] - truth0[0]).toFixed(4), width_pt: +halfW.toFixed(1), height_pt: +halfH.toFixed(1), brush_radius_pt: 35 })

// R3: a dent wider than the brush, dug by covering the error with that footprint (no hand-made plan)
const dg = { x0: C[0] + 0.05 * K, y0: C[1] - 0.45 * K, x1: C[0] + 0.65 * K, y1: C[1] - 0.05 * K, step: 0.04 * K }
await call('run_steps', { steps: parkStep }); await mistOn()
const base = body(await call('measure_capture', { mode: 'depth', grid: dg, scale: table }))
// the loop measures depth every round, so the depth view stays on; the brush works in it too
const cells = (j, i) => [(dg.x0 + i * dg.step - C[0]) / K, -(dg.y0 + j * dg.step - C[1]) / K]
const want = (x, up) => 0.07 * Math.max(0, 1 - ((x - 0.35) / 0.26) ** 2 - ((up - 0.25) / 0.14) ** 2)
const target = base.values.map((r, j) => r.map((d, i) => d === null ? null : +(d - want(...cells(j, i))).toFixed(4)))
const t0 = Date.now()
const loop = body(await call('stroke_loop', {
  error: 'depth', tolerance: 0.012, max_rounds: 14, per_round: 6, max_passes: 3,
  measure: { grid: dg, scale: table }, target_values: target,
  add: { kind: 'dab', length: 12, gain: Math.max(0.006, peak), footprint: Math.max(20, (halfW + halfH) / 2) },
  remove: { kind: 'dab', length: 12, gain: Math.max(0.006, peak), footprint: Math.max(20, (halfW + halfH) / 2), modifiers: ['ctrl'] },
  before_measure: [...parkStep], undo_key: 'cmd+z',
}).catch(error => ({ structuredContent: { error: String(error).slice(0, 400) } })))
note('a wide dent by footprint cover', { converged: loop.converged, start: loop.start, final: loop.final, rounds: loop.rounds?.length, strokes: loop.strokes, ms: Date.now() - t0, stopped: loop.stopped ?? loop.error ?? null, undone: (loop.rounds ?? []).filter(r => r.undone).length })
await call('run_steps', { steps: parkStep })
const end = body(await call('measure_capture', { mode: 'depth', grid: dg, scale: table }))
await flat()
const pts = []; base.values.forEach((r, j) => r.forEach((_, i) => pts.push(cells(j, i))))
const tNow = await truthDepth(pts); await reset(); const tBase = await truthDepth(pts)
let k = 0; const errTruth = []; base.values.forEach((r, j) => r.forEach((_, i) => { const dug = tBase[k] - tNow[k]; errTruth.push(want(...cells(j, i)) - dug); k++ }))
note('the dent against the mesh', { max_m: +Math.max(...errTruth.map(Math.abs)).toFixed(4), rms_m: +Math.sqrt(errTruth.reduce((s, e) => s + e * e, 0) / errTruth.length).toFixed(4), deepest_m: +Math.max(...tBase.map((b, i) => b - tNow[i])).toFixed(4), wanted_m: 0.07, clamped: end.clamped ?? 0 })
fs.writeFileSync(W + '/live_fields.json', JSON.stringify(out, null, 1))
await done()
