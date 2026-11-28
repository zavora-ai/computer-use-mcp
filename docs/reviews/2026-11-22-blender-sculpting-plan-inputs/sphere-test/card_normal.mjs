// Cards for brushes that move the surface along its normal: stroke in the front view, read the profile in the side view.
import { init, view, done, stats } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/lib.mjs'
import { setBrush, setSize, setStrength, strokes, seeOutline, saveBase, reset, truthExtent, setPark, setView } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/sculpt.mjs'
import fs from 'node:fs'
const t0 = Date.now()
await init(); const v = await view(); const region = v.region
setPark([region.x + region.width - 30, region.y + region.height - 30])
await saveBase(); await reset()
await setView('numpad1', region); const front = await seeOutline('front_base')
await setView('numpad3', region); const side = await seeOutline('side_base')
const zs = []; for (let z = 0.5; z >= -0.5001; z -= 0.05) zs.push(+z.toFixed(2))
const truth0 = await truthExtent('y', 'z', -1, zs, 0.03, ['x', 0.04])
const K = side.r
console.log('front', front.cx, front.cy, front.r, 'side', side.cx, side.cy, side.r)
/** Profile change against the base side outline: per row, the larger of the two edges' outward movement. */
function profile(o) {
  const rows = []
  for (const r of o.rows) { const b = side.rows.find(x => x[0] === r[0]); if (!b) continue; rows.push([r[0], b[1] - r[1], r[2] - b[2]]) }
  const sumL = rows.reduce((a, r) => a + Math.abs(r[1]), 0), sumR = rows.reduce((a, r) => a + Math.abs(r[2]), 0)
  const k = sumL > sumR ? 1 : 2
  const d = rows.map(r => [r[0], r[k]])
  const peak = d.reduce((a, r) => Math.abs(r[1]) > Math.abs(a[1]) ? r : a, [0, 0])
  const wide = d.filter(r => Math.abs(r[1]) > Math.abs(peak[1]) / 2).length
  return { side: k === 1 ? 'left' : 'right', peak_px: +peak[1].toFixed(1), peak_m: +(peak[1] / K).toFixed(4), at_z: +((side.cy - peak[0]) / K).toFixed(3), half_width_m: +(wide / K).toFixed(3) }
}
const C = [Math.round(front.cx), Math.round(front.cy)]
const vline = len => [[C[0], C[1] - len / 2], [C[0], C[1] + len / 2]]
const hline = (len, dz) => [[C[0] - len / 2, C[1] + dz], [C[0] + len / 2, C[1] + dz]]
const trials = [
  { brush: 'Draw', size: 100, strength: 0.5, passes: 1, path: vline(60) },
  { brush: 'Draw', size: 100, strength: 0.5, passes: 3, path: vline(60) },
  { brush: 'Draw', size: 100, strength: 1.0, passes: 1, path: vline(60) },
  { brush: 'Draw', size: 100, strength: 0.5, passes: 1, path: vline(60), modifiers: ['ctrl'] },
  { brush: 'Draw', size: 200, strength: 0.5, passes: 1, path: vline(60) },
  { brush: 'Clay Strips', size: 100, strength: 0.5, passes: 1, path: vline(60) },
  { brush: 'Clay Strips', size: 100, strength: 0.5, passes: 3, path: vline(60) },
  { brush: 'Clay Strips', size: 100, strength: 1.0, passes: 1, path: vline(60) },
  { brush: 'Inflate', size: 100, strength: 0.5, passes: 1, path: vline(60) },
  { brush: 'Crease', size: 100, strength: 0.5, passes: 1, path: hline(160, 0) },
  { brush: 'Crease', size: 100, strength: 1.0, passes: 1, path: hline(160, 0) },
]
const only = process.argv[2]
const out = []; let brush = null, size = null, strength = null
for (const t of trials) {
  if (only && !t.brush.startsWith(only)) continue
  try {
    if (t.brush !== brush) { const got = await setBrush(t.brush); console.log('brush', got); brush = t.brush; size = strength = null }
    if (t.size !== size) { await setSize(t.size); size = t.size }
    if (t.strength !== strength) { await setStrength(t.strength); strength = t.strength }
    await reset(); await setView('numpad1', region)
    await strokes(Array.from({ length: t.passes }, (_, i) => ({ path: i % 2 ? [...t.path].reverse() : t.path, steps: 8, ...(t.modifiers ? { modifiers: t.modifiers } : {}) })))
    await setView('numpad3', region)
    const o = await seeOutline(`${t.brush.replace(' ', '')}_${t.size}_${t.strength}_${t.passes}${t.modifiers ? '_sub' : ''}`)
    const p = profile(o)
    const truth = await truthExtent('y', 'z', -1, zs, 0.03, ['x', 0.04])
    const dt = truth.map((y, i) => y - truth0[i]); const ti = dt.reduce((a, d, i) => Math.abs(d) > Math.abs(dt[a]) ? i : a, 0)
    const row = { brush: t.brush, size: t.size, strength: t.strength, passes: t.passes, sub: Boolean(t.modifiers), ...p, truth_m: +dt[ti].toFixed(4), truth_z: zs[ti] }
    out.push(row); console.log(JSON.stringify(row))
  } catch (error) { console.log('TRIAL FAILED', t.brush, String(error).slice(0, 300)); brush = null }
}
await reset(); await setView('numpad1', region)
fs.writeFileSync(process.env.SCULPT_WORK + `/card_normal${only ? '_' + only : ''}.json`, JSON.stringify({ px_per_m: K, rows: out, seconds: (Date.now() - t0) / 1000, stats }, null, 1))
console.log(JSON.stringify(stats), (Date.now() - t0) / 1000, 's'); await done()
