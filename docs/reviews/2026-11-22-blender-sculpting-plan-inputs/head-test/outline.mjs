// Level 1: Grab the mesh's outline to the drawing's, front and side, closed loop on what the screen shows.
// node outline.mjs '<schedule json>'   e.g. '[["front",300,12,6],["side",300,12,6]]'  (view, brush Size px, tolerance px, max rounds)
import { init, done, stats, win, q } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/lib.mjs'
import { setBrush, setSize, setStrength, strokes, seeOutline, setPark, setView, eye } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/sculpt.mjs'
import fs from 'node:fs'
const W = process.env.SCULPT_WORK, t0 = Date.now()
const M = JSON.parse(fs.readFileSync(W + '/map.json', 'utf8')), T = JSON.parse(fs.readFileSync(W + '/targets.json', 'utf8'))
await init(); setPark([M.region.x + M.region.width - 30, M.region.y + M.region.height - 30])
const N = 72, UNDER = 0.65, INSET = 6
const a = T.m_per_px * M.K, ox = M.cx - win.bounds.x, oy = M.cy - win.bounds.y
const see = async (which, name) => {
  const o = await seeOutline(name)
  const t = T[which]
  return eye('compare', o.file, `${W}/target_${which}.png`, a, ox - t.cx * a, oy - t.cz * a, N, ox, oy, o.file.replace('.png', '_cmp.png'))
}
const sum = c => { const e = c.cur.map((r, i) => c.tgt[i] - r); return { iou: c.iou, max_px: +Math.max(...e.map(Math.abs)).toFixed(1), rms_px: +Math.sqrt(e.reduce((s, x) => s + x * x, 0) / e.length).toFixed(1) } }
console.log('brush', await setBrush('Grab')); await setStrength(0.5)
let gain = 0.45, log = []
for (const [which, size, tol, maxRounds] of JSON.parse(process.argv[2])) {
  await setSize(size); const Rb = size / 2
  await setView(which === 'front' ? 'numpad1' : 'numpad3', M.region)
  let c = await see(which, `${which}_${size}_start`)
  console.log(which, size, 'start', JSON.stringify(sum(c)))
  for (let round = 0; round < maxRounds; round++) {
    const e = c.cur.map((r, i) => c.tgt[i] - r)
    const cand = e.map((x, i) => ({ i, x, th: 2 * Math.PI * i / N })).filter(k => Math.abs(k.x) > tol && (which !== 'front' || Math.cos(k.th) > -0.02)).sort((p, r) => Math.abs(r.x) - Math.abs(p.x))
    if (!cand.length) break
    const picked = []
    for (const k of cand) {
      const far = picked.every(p => { let d = Math.abs(p.th - k.th); d = Math.min(d, 2 * Math.PI - d); return d * c.cur[k.i] >= 0.9 * Rb })
      if (far) picked.push(k); if (picked.length >= 9) break
    }
    const plan = picked.map(k => {
      const u = [Math.cos(k.th), -Math.sin(k.th)], r0 = c.cur[k.i] - INSET
      const L = Math.sign(k.x) * Math.min(0.7 * Rb, Math.max(10, Math.abs(k.x) * UNDER / gain + 8))
      const p = [M.cx + r0 * u[0], M.cy + r0 * u[1]]
      return { ...k, L, path: [p.map(Math.round), [Math.round(p[0] + L * u[0]), Math.round(p[1] + L * u[1])]] }
    })
    await strokes(plan.map(p => ({ path: p.path, steps: 10 })))
    const c2 = await see(which, `${which}_${size}_${round}`)
    const got = plan.map(p => (c2.cur[p.i] - c.cur[p.i]) / p.L).filter(g => g > 0.05 && g < 1.5).sort((x, y) => x - y)
    if (got.length) gain = 0.5 * gain + 0.5 * got[Math.floor(got.length / 2)]
    c = c2
    const row = { view: which, size, round, strokes: plan.length, gain: +gain.toFixed(2), ...sum(c) }
    log.push(row); console.log(JSON.stringify(row))
  }
}
const out = { seconds: +((Date.now() - t0) / 1000).toFixed(1), strokes: stats.strokes, calls: stats.calls, waits: stats.waits, log }
fs.writeFileSync(W + `/outline_${Date.now()}.json`, JSON.stringify(out, null, 1))
console.log('DONE', JSON.stringify({ seconds: out.seconds, strokes: out.strokes, calls: out.calls, waits: out.waits }))
await done()
