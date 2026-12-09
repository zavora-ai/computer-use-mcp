import { init, view, done, stats } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/lib.mjs'
import { setBrush, setSize, setStrength, strokes, seeOutline, saveBase, reset, truthExtent, setPark } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/sculpt.mjs'
import fs from 'node:fs'
const t0 = Date.now()
await init(); const v = await view(); setPark([v.region.x + v.region.width - 30, v.region.y + v.region.height - 30])
await saveBase()
console.log('brush', await setBrush('Grab'))
const base = await seeOutline('base'); const row0 = Math.round(base.cy)
const edge = o => o.rows.find(r => r[0] === row0)[2]
const e0 = edge(base); console.log('base', base.cx, base.cy, base.r, 'edge', e0)
const out = []
for (const size of [100, 200]) {
  await setSize(size)
  for (const strength of [0.5, 1.0]) {
    await setStrength(strength)
    for (const drag of [40, 80]) {
      await reset()
      const p = [Math.round(e0 - 6), row0]
      await strokes([{ path: [p, [p[0] + drag, row0]], steps: 10 }])
      const o = await seeOutline(`grab_${size}_${strength}_${drag}`)
      const moved = edge(o) - e0
      // footprint: rows whose right edge moved more than half the peak
      const d = o.rows.map(r => { const b = base.rows.find(x => x[0] === r[0]); return b ? r[2] - b[2] : 0 })
      const peak = Math.max(...d), wide = d.filter(x => x > peak / 2).length
      const truth = (await truthExtent('x', 'z', 1, [0]))[0]
      const row = { size, strength, drag, moved_px: +moved.toFixed(1), gain: +(moved / drag).toFixed(3), peak_px: +peak.toFixed(1), half_width_px: wide, truth_px: +((truth - 1) * base.r).toFixed(1) }
      out.push(row); console.log(JSON.stringify(row))
    }
  }
}
await reset()
fs.writeFileSync(process.env.SCULPT_WORK + '/card_grab.json', JSON.stringify({ px_per_m: base.r, rows: out, seconds: (Date.now() - t0) / 1000, stats }, null, 1))
console.log(JSON.stringify(stats), (Date.now() - t0) / 1000, 's'); await done()
