// Dig an eye socket to a target shape with the depth view as the eye: measure the dent on a grid, dig where it is
// too shallow, fill where it is too deep. The mirror makes the other eye. The mesh is read back only to compare.
import { init, done, stats, win, q } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/lib.mjs'
import { setBrush, setSize, setStrength, strokes, setPark, setView, eye, seeDepth, truthDepth, flat } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/sculpt.mjs'
import fs from 'node:fs'
const W = process.env.SCULPT_WORK, t0 = Date.now()
const M = JSON.parse(fs.readFileSync(W + '/map.json', 'utf8')), CAL = JSON.parse(fs.readFileSync(W + '/depthcal.json', 'utf8'))
await init(); setPark([M.region.x + M.region.width - 30, M.region.y + M.region.height - 30])
const depthOf = g => { if (g <= CAL[0][0]) return CAL[0][1]; for (let i = 1; i < CAL.length; i++) if (g <= CAL[i][0]) { const [g0, d0] = CAL[i - 1], [g1, d1] = CAL[i]; return d0 + (d1 - d0) * (g - g0) / Math.max(1e-6, g1 - g0) } return CAL.at(-1)[1] }
const C = { x: 0.337, z: -0.12, a: 0.19, b: 0.12, d: Number(process.argv[2] ?? 0.10) }, TOL = 0.012, STEP = 12
const X0 = Math.round(M.cx - win.bounds.x + 0.12 * M.K), Y0 = Math.round(M.cy - win.bounds.y - 0.06 * M.K), NX = 11, NY = 10
const cells = []; for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) { const px = X0 + i * STEP, py = Y0 + j * STEP; const x = (px + win.bounds.x - M.cx) / M.K, z = (M.cy - py - win.bounds.y) / M.K; cells.push({ i, j, px, py, x, z, t: C.d * Math.max(0, 1 - ((x - C.x) / C.a) ** 2 - ((z - C.z) / C.b) ** 2) }) }
const measure = async name => { const f = await seeDepth(name); const g = eye('gray', f, X0, Y0, X0 + (NX - 1) * STEP, Y0 + (NY - 1) * STEP, STEP).rows; return cells.map(c => depthOf(g[c.j][c.i])) }
const sum = e => ({ max: +Math.max(...e.map(Math.abs)).toFixed(3), rms: +Math.sqrt(e.reduce((s, x) => s + x * x, 0) / e.length).toFixed(4) })
await flat(); await setView('numpad1', M.region)
console.log('brush', await setBrush('Draw')); await setSize(70); await setStrength(0.5)
const base = await measure('sock_base'), tbase = await truthDepth(cells.map(c => [c.x, c.z]))
let per = 0.015, log = [], cur = base
for (let round = 0; round < 14; round++) {
  const E = cells.map((c, k) => c.t - (base[k] - cur[k]))
  const cand = cells.map((c, k) => ({ c, e: E[k] })).filter(r => Math.abs(r.e) > TOL).sort((p, r) => Math.abs(r.e) - Math.abs(p.e))
  if (!cand.length) break
  const picked = []
  for (const k of cand) { if (picked.every(p => Math.hypot(p.c.px - k.c.px, p.c.py - k.c.py) >= 40)) picked.push(k); if (picked.length >= 3) break }
  const list = []
  for (const k of picked) {
    const dig = k.e > 0; k.passes = Math.max(1, Math.min(4, Math.round(0.6 * Math.abs(k.e) / per)))
    const X = win.bounds.x + k.c.px, Y = win.bounds.y + k.c.py
    for (let n = 0; n < k.passes; n++) list.push({ path: n % 2 ? [[X + 6, Y], [X - 6, Y]] : [[X - 6, Y], [X + 6, Y]], steps: 5, ...(dig ? { modifiers: ['ctrl'] } : {}) })
  }
  await strokes(list)
  const next = await measure(`sock_${round}`), tnow = await truthDepth(cells.map(c => [c.x, c.z]))
  for (const k of picked) { const idx = cells.indexOf(k.c); const got = Math.abs(cur[idx] - next[idx]) / k.passes; if (got > 0.003 && got < 0.08) per = 0.5 * per + 0.5 * got }
  cur = next
  const eEye = cells.map((c, k) => c.t - (base[k] - cur[k])), eTruth = cells.map((c, k) => c.t - (tbase[k] - tnow[k]))
  const row = { round, strokes: list.length, per: +per.toFixed(3), eye: sum(eEye), truth: sum(eTruth), eyes_differ: sum(cells.map((c, k) => (base[k] - cur[k]) - (tbase[k] - tnow[k]))) }
  log.push(row); console.log(JSON.stringify(row))
}
const out = { target: C, seconds: +((Date.now() - t0) / 1000).toFixed(1), strokes: stats.strokes, waits: stats.waits, log }
fs.writeFileSync(W + '/socket.json', JSON.stringify(out, null, 1))
console.log('DONE', JSON.stringify({ seconds: out.seconds, strokes: out.strokes, waits: out.waits }))
await done()
