// Depth by the screen: Mist pass calibrated on the untouched sphere (known shape), then a dent read from gray levels.
import { init, q, view, shot, sleep, done, win, stats, steps } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/lib.mjs'
import { reset, setView, setPark, eye, setBrush, setSize, setStrength, strokes, truthDepth, seeOutline } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/sculpt.mjs'
import fs from 'node:fs'
const t0 = Date.now()
await init(); const v = await view(); setPark([v.region.x + v.region.width - 30, v.region.y + v.region.height - 30])
const flat = () => q(`import bpy
sh=ctx()["area"].spaces.active.shading; sh.type='SOLID'`)
const START = Number(process.argv[2] ?? 0.1), DEPTH = Number(process.argv[3] ?? 1.2)
const mist = async () => { await q(`import bpy
sc=bpy.context.scene; ms=sc.world.mist_settings; ms.falloff='LINEAR'; ms.start=${START}; ms.depth=${DEPTH}
sh=ctx()["area"].spaces.active.shading; sh.type='MATERIAL'; sh.render_pass='MIST'`); await sleep(1200) }
await reset(); await flat(); await setView('numpad1', v.region)
const base = await seeOutline('d_base'); const K = base.r
const ix = x => Math.round(base.cx - win.bounds.x + x * K), iy = z => Math.round(base.cy - win.bounds.y - z * K)
// calibrate: gray against the sphere's own depth sqrt(1 - r^2), along a row away from where the dent will go
await mist(); const cal = await shot('d_cal', { width: win.bounds.width })
const table = []
for (let x = 0; x <= 0.96; x += 0.02) { const g = eye('gray', cal.file, ix(-x), iy(-0.2), ix(-x), iy(-0.2), 1).rows[0][0]; table.push([g, Math.sqrt(Math.max(0, 1 - x * x - 0.04))]) }
table.sort((a, b) => a[0] - b[0])
const depthOf = g => { for (let i = 1; i < table.length; i++) if (g <= table[i][0]) { const [g0, d0] = table[i - 1], [g1, d1] = table[i]; return d0 + (d1 - d0) * (g - g0) / Math.max(1e-6, g1 - g0) } return table.at(-1)[1] }
console.log('table', table.filter((_, i) => i % 4 === 0).map(r => r[0] + ':' + r[1].toFixed(3)).join(' '))
console.log('calibration gray range', table[0][0], table.at(-1)[0], 'levels per metre near the front', ((table.at(-1)[0] - table.at(-8)[0]) / (table.at(-1)[1] - table.at(-8)[1])).toFixed(0))
// the grid over the dent
const grid = []; for (let z = 0.37; z >= 0.129; z -= 0.03) for (let x = 0.23; x <= 0.471; x += 0.03) grid.push([+x.toFixed(2), +z.toFixed(2)])
const read = async name => { await steps([{ tool: 'mouse_move', args: { coordinate: [v.region.x + v.region.width - 30, v.region.y + v.region.height - 30] } }, { tool: 'wait', args: { duration: 0.2 } }]); await mist(); const s = await shot(name, { width: win.bounds.width }); return grid.map(([x, z]) => depthOf(eye('gray', s.file, ix(x), iy(z), ix(x), iy(z), 1).rows[0][0])) }
const eye0 = await read('d_before'), truth0 = await truthDepth(grid)
await flat()
console.log('brush', await setBrush('Draw')); await setSize(70); await setStrength(0.5)
const out = []
for (const passes of [2, 2, 2]) {
  const p = [base.cx + 0.35 * K, base.cy - 0.25 * K]
  await strokes(Array.from({ length: passes }, (_, k) => ({ path: k % 2 ? [[p[0], p[1] + 8], [p[0], p[1] - 8]] : [[p[0], p[1] - 8], [p[0], p[1] + 8]], steps: 6, modifiers: ['ctrl'] })))
  const e = await read(`d_after${out.length}`), t = await truthDepth(grid)
  await flat()
  const de = e.map((d, i) => eye0[i] - d), dt = t.map((d, i) => truth0[i] - d)
  const diffs = de.map((d, i) => Math.abs(d - dt[i]))
  const row = { passes_total: (out.length + 1) * 2, dent_eye_m: +Math.max(...de).toFixed(4), dent_truth_m: +Math.max(...dt).toFixed(4), grid_max_diff_m: +Math.max(...diffs).toFixed(4), grid_mean_diff_m: +(diffs.reduce((a, b) => a + b, 0) / diffs.length).toFixed(4) }
  out.push(row); console.log(JSON.stringify(row))
}
// what the outline says about the same dent, from the side
await setView('numpad3', v.region); const side = await seeOutline('d_side'); await setView('numpad1', v.region)
fs.writeFileSync(process.env.SCULPT_WORK + '/depth_eye.json', JSON.stringify({ start: START, depth: DEPTH, rows: out, seconds: (Date.now() - t0) / 1000 }, null, 1))
await q(`import bpy
bpy.ops.wm.save_as_mainfile(filepath="${process.env.SCULPT_WORK}/dent.blend", copy=True)`)
console.log((Date.now() - t0) / 1000, 's', JSON.stringify(stats)); await done()
