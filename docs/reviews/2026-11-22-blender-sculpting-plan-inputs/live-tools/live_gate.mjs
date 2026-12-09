// R4 live: the surface check on the head test's saved tries. Try 1 matched the outline best and had a hollow, ridged
// face; try 3 was the clean blockout with features. Also R2's mechanism: try 3's depth field kept as a reference and
// try 1 compared with it per region.
import { init, view, done, call, q, sleep, body, win } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/lib.mjs'
import { mistOn, flat, normalView } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/sculpt.mjs'
import fs from 'node:fs'
const W = process.env.SCULPT_WORK, H = process.argv[2], out = {}
const w = await init(); const v0 = await view()
const c = [v0.region.x + v0.region.width / 2, v0.region.y + v0.region.height / 2], park = [v0.region.x + v0.region.width - 30, v0.region.y + v0.region.height - 30]
async function open(file) {
  fs.writeFileSync(`${W}/probe/cmd.py`, `import bpy\nbpy.ops.wm.open_mainfile(filepath="${H}/${file}")`); await sleep(3500)
  await q(`import bpy\nfor o in bpy.data.objects:\n    if o.name != "ball": o.hide_set(True)`)
  await call('run_steps', { steps: [{ tool: 'mouse_move', args: { coordinate: c } }, { tool: 'key', args: { text: 'numpad1' } }, { tool: 'wait', args: { duration: 0.4 } }, { tool: 'key', args: { text: 'home' } }, { tool: 'wait', args: { duration: 0.6 } },
    { tool: 'mouse_move', args: { coordinate: park } }, { tool: 'wait', args: { duration: 0.3 } }] })
  const v = await view([[0, 0, 0], [1, 0, 0]])
  const K = v.pts[1][0] - v.pts[0][0], ox = v.pts[0][0] - w.bounds.x, oy = v.pts[0][1] - w.bounds.y
  return { K, grid: { x0: ox - 0.42 * K, y0: oy - 0.45 * K, x1: ox + 0.42 * K, y1: oy + 0.88 * K, step: 0.035 * K }, at: (x, z) => [ox + x * K, oy - z * K] }
}
let ref
const regionsOf = m => [
  { name: 'forehead', box: [...m.at(-0.3, 0.45), 0.6 * m.K, 0.3 * m.K] }, { name: 'eyes', box: [...m.at(-0.42, 0.02), 0.84 * m.K, 0.26 * m.K] },
  { name: 'nose', box: [...m.at(-0.13, -0.2), 0.26 * m.K, 0.3 * m.K] }, { name: 'lips', box: [...m.at(-0.22, -0.55), 0.44 * m.K, 0.26 * m.K] },
  { name: 'cheeks', box: [...m.at(-0.42, -0.25), 0.84 * m.K, 0.3 * m.K] }, { name: 'chin', box: [...m.at(-0.2, -0.8), 0.4 * m.K, 0.12 * m.K] },
]
for (const [name, file] of [['try 3 (clean blockout with features)', 'head_final.blend'], ['blockout before features', 'level1b.blend'], ['try 2 (centre dabs)', 'level2_centre_dabs.blend'], ['try 1 (small brushes at the outline)', 'fail_small_brush.blend'], ['after the zoomed pass (lips as bars)', 'head_v2.blend']]) {
  const m = await open(file)
  await normalView()
  const s = body(await call('measure_capture', { mode: 'surface', grid: m.grid, fold_degrees: 45 }))
  out[name] = { roughness: s.roughness, turn_mean: s.turn?.mean, turn_p95: s.turn?.p95, turn_max: s.turn?.max, folds: s.folds, cells: s.cells }
  if (file === 'head_final.blend') { await mistOn(); const d = body(await call('measure_capture', { mode: 'depth', grid: m.grid, save_as: 'try3' })); out.reference = { saved_as: d.saved_as, grey: [d.min, d.max], px_per_m: +m.K.toFixed(1) }; ref = m }
  if (file === 'fail_small_brush.blend') {
    await mistOn()
    // the same window grid as the reference: each file frames itself, so the scale differs a little (noted)
    const d = body(await call('measure_capture', { mode: 'depth', grid: ref.grid, against: 'try3', regions: regionsOf(ref) }))
    out.framing = { reference_px_per_m: +ref.K.toFixed(1), this_px_per_m: +m.K.toFixed(1) }
    out['try 1 against try 3, by region (grey levels; + try 1 is nearer the viewer)'] = d.error ? Object.fromEntries(Object.entries(d.regions).map(([k, r]) => [k, { mean: r.mean, max: r.max }])) : d
  }
  console.log(name, JSON.stringify(out[name]))
}
console.log(JSON.stringify(out.reference), JSON.stringify(out.framing), JSON.stringify(out['try 1 against try 3, by region (grey levels; + try 1 is nearer the viewer)']))
fs.writeFileSync(W + '/live_gate.json', JSON.stringify(out, null, 1))
await flat(); await done()
