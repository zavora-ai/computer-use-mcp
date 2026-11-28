// Level 2: the face's centre-line profile. Strokes are made in the front view, where a point on the centre line is
// exactly under the pointer; the result is read in the side view. Add: a short vertical Draw stroke on the centre
// line. Remove: a horizontal Draw stroke (Ctrl) across it, so the dent is wide enough for the outline to show it.
// node profile.mjs '<schedule json>'  e.g. '[[90,6,6],[56,3,8]]'  (brush Size px, tolerance px, max rounds)
import { init, done, stats, win, q } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/lib.mjs'
import { setBrush, setSize, setStrength, strokes, seeOutline, setPark, setView, eye } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/sculpt.mjs'
import fs from 'node:fs'
const W = process.env.SCULPT_WORK, t0 = Date.now()
const M = JSON.parse(fs.readFileSync(W + '/' + (process.env.SCULPT_MAP ?? 'map.json'), 'utf8')), T = JSON.parse(fs.readFileSync(W + '/targets.json', 'utf8')); M.scx ??= M.cx; M.scy ??= M.cy
await init(); setPark([M.region.x + M.region.width - 30, M.region.y + M.region.height - 30])
const UNDER = 0.6, Z_TOP = Number(process.argv[3] ?? 0.30), Z_BOTTOM = Number(process.argv[4] ?? -0.85)
const a = T.m_per_px * M.K, ox = M.scx - win.bounds.x, oy = M.scy - win.bounds.y
const see = async name => { const o = await seeOutline(name); return eye('compare', o.file, `${W}/target_side.png`, a, ox - T.side.cx * a, oy - T.side.cz * a, 8, ox, oy, o.file.replace('.png', '_cmp.png')) }
const yTop = Math.round(oy - Z_TOP * M.K), yBot = Math.round(oy - Z_BOTTOM * M.K)
// per row: how far the target's front edge is beyond the mesh's (px; + means add)
const errs = c => c.rows.filter(r => r[0] >= yTop && r[0] <= yBot).map(r => ({ y: r[0], e: r[1] - r[3] }))
const sum = E => ({ max_px: Math.max(...E.map(r => Math.abs(r.e))), rms_px: +Math.sqrt(E.reduce((s, r) => s + r.e * r.e, 0) / E.length).toFixed(1) })
console.log('brush', await setBrush('Draw')); await setStrength(0.5)
let per = { add: 4.5 * M.K / 290, sub: 4.5 * M.K / 290 }, log = []
for (const [size, tol, maxRounds] of JSON.parse(process.argv[2])) {
  await setSize(size); const Rb = size / 2
  await setView('numpad3', M.region)
  let c = await see(`p_${size}_start`); let E = errs(c)
  console.log(size, 'start', JSON.stringify(sum(E)))
  for (let round = 0; round < maxRounds; round++) {
    const cand = E.filter(r => Math.abs(r.e) > tol).sort((p, r) => Math.abs(r.e) - Math.abs(p.e))
    if (!cand.length) break
    const picked = []
    for (const k of cand) { if (picked.every(p => Math.abs(p.y - k.y) >= 1.2 * Rb)) picked.push(k); if (picked.length >= 4) break }
    const list = []
    for (const k of picked) {
      const add = k.e > 0, passes = Math.max(1, Math.min(4, Math.round(UNDER * Math.abs(k.e) / per[add ? 'add' : 'sub'])))
      const zRow = (M.scy - (win.bounds.y + k.y)) / M.K
      const X = Math.round(M.cx), Y = Math.round(M.cy - zRow * M.K)
      k.add = add; k.passes = passes
      for (let n = 0; n < passes; n++) {
        // as wide as the feature is in the front drawing; from just off the centre line outward (the mirror does the other side)
        const z = (M.cy - Y) / M.K
        const half = (z > -0.25 ? 0.25 : z > -0.52 ? 0.11 : z > -0.80 ? 0.20 : 0.16) * M.K
        const path = [[X + 0.35 * Rb, Y], [X + Math.max(half, 0.35 * Rb + 6), Y]]
        list.push({ path: (n % 2 ? [...path].reverse() : path).map(p => p.map(Math.round)), steps: 6, ...(add ? {} : { modifiers: ['ctrl'] }) })
      }
    }
    await setView('numpad1', M.region); await strokes(list); await setView('numpad3', M.region)
    const c2 = await see(`p_${size}_${round}`), E2 = errs(c2)
    for (const k of picked) { const now = E2.find(r => r.y === k.y); if (!now) continue; const got = Math.abs(k.e - now.e) / k.passes; const key = k.add ? 'add' : 'sub'; if (got > 0.8 * M.K / 290 && got < 20 * M.K / 290) per[key] = 0.5 * per[key] + 0.5 * got }
    c = c2; E = E2
    const row = { size, round, strokes: list.length, adds: picked.filter(k => k.add).length, subs: picked.filter(k => !k.add).length, per_add: +per.add.toFixed(1), per_sub: +per.sub.toFixed(1), iou: c.iou, ...sum(E) }
    log.push(row); console.log(JSON.stringify(row))
  }
}
const out = { seconds: +((Date.now() - t0) / 1000).toFixed(1), strokes: stats.strokes, calls: stats.calls, waits: stats.waits, log }
fs.writeFileSync(W + `/profile_${Date.now()}.json`, JSON.stringify(out, null, 1))
console.log('DONE', JSON.stringify({ seconds: out.seconds, strokes: out.strokes, calls: out.calls, waits: out.waits }))
await done()
